/**
 * MQTT 3.1.1 packets: enough of the protocol for a client that connects, subscribes, publishes
 * and receives at any quality of service. Pure: bytes in, bytes out; the page owns the socket.
 */

export class MqttError extends Error {}

export type QoS = 0 | 1 | 2;

export interface ConnectOptions {
	clientId: string;
	username?: string;
	password?: string;
	/** Seconds between pings; 0 turns keep-alive off. */
	keepAlive: number;
	/** Start a fresh session instead of resuming one saved for this client id. */
	clean: boolean;
}

export type Packet =
	| { type: 'connack'; sessionPresent: boolean; code: number }
	| {
			type: 'publish';
			topic: string;
			payload: Uint8Array;
			qos: QoS;
			retain: boolean;
			dup: boolean;
			id?: number;
	  }
	| { type: 'puback' | 'pubrec' | 'pubrel' | 'pubcomp' | 'unsuback'; id: number }
	| { type: 'suback'; id: number; granted: number[] }
	| { type: 'pingresp' }
	| { type: 'other'; code: number };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function str(text: string): Uint8Array {
	const bytes = encoder.encode(text);
	if (bytes.length > 65535) throw new MqttError('That text is too long for MQTT (65,535 bytes at most).');
	const out = new Uint8Array(bytes.length + 2);
	out[0] = bytes.length >> 8;
	out[1] = bytes.length & 0xff;
	out.set(bytes, 2);
	return out;
}

const u16 = (value: number) => new Uint8Array([value >> 8, value & 0xff]);

function packet(header: number, ...parts: Uint8Array[]): Uint8Array {
	let length = parts.reduce((sum, part) => sum + part.length, 0);
	if (length > 268_435_455) throw new MqttError('That message is too large for MQTT (256 MB at most).');
	const prefix = [header];
	const total = length;
	do {
		let byte = length % 128;
		length = Math.floor(length / 128);
		if (length > 0) byte |= 0x80;
		prefix.push(byte);
	} while (length > 0);
	const out = new Uint8Array(prefix.length + total);
	out.set(prefix);
	let at = prefix.length;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

export function encodeConnect(options: ConnectOptions): Uint8Array {
	let flags = options.clean ? 0x02 : 0;
	const payload = [str(options.clientId)];
	if (options.username !== undefined && options.username !== '') {
		flags |= 0x80;
		payload.push(str(options.username));
	}
	if (options.password !== undefined && options.password !== '') {
		if (!(flags & 0x80)) throw new MqttError('MQTT 3.1.1 needs a username to go with a password.');
		flags |= 0x40;
		payload.push(str(options.password));
	}
	if (!options.clientId && !options.clean) {
		throw new MqttError('An empty client id only works with a fresh session.');
	}
	const keepAlive = Math.max(0, Math.min(65535, Math.floor(options.keepAlive)));
	return packet(0x10, str('MQTT'), new Uint8Array([4, flags]), u16(keepAlive), ...payload);
}

/** Why a topic can't be published to, or "" if it is fine. */
export function topicProblem(topic: string): string {
	if (!topic) return 'Type a topic to publish to.';
	if (/[#+]/.test(topic)) return 'A topic to publish to can’t contain the wildcards + or #.';
	if (topic.includes('\0')) return 'A topic can’t contain a null character.';
	return '';
}

/** Why a topic filter can't be subscribed to, or "" if it is fine. */
export function filterProblem(filter: string): string {
	if (!filter) return 'Type a topic to subscribe to, such as sensors/# for everything under sensors.';
	const levels = filter.split('/');
	for (const [i, level] of levels.entries()) {
		if (level.includes('#') && (level !== '#' || i !== levels.length - 1)) {
			return 'The wildcard # must be a whole level and the last one: sensors/# works, sensors/#/x doesn’t.';
		}
		if (level.includes('+') && level !== '+') {
			return 'The wildcard + must be a whole level: sensors/+/temp works, sensors/a+/temp doesn’t.';
		}
	}
	return '';
}

/** Whether a message on `topic` is covered by a subscription to `filter`. */
export function topicMatches(filter: string, topic: string): boolean {
	const f = filter.split('/');
	const t = topic.split('/');
	// Topics starting with $ (broker internals) aren't matched by wildcards at the first level.
	if (topic.startsWith('$') && (f[0] === '#' || f[0] === '+')) return false;
	for (let i = 0; i < f.length; i++) {
		if (f[i] === '#') return true;
		if (i >= t.length) return false;
		if (f[i] !== '+' && f[i] !== t[i]) return false;
	}
	return f.length === t.length;
}

export function encodePublish(message: {
	topic: string;
	payload: Uint8Array;
	qos: QoS;
	retain: boolean;
	id?: number;
	dup?: boolean;
}): Uint8Array {
	const problem = topicProblem(message.topic);
	if (problem) throw new MqttError(problem);
	const header = 0x30 | (message.dup ? 8 : 0) | (message.qos << 1) | (message.retain ? 1 : 0);
	if (message.qos === 0) return packet(header, str(message.topic), message.payload);
	if (!message.id) throw new MqttError('A message with QoS 1 or 2 needs a packet id.');
	return packet(header, str(message.topic), u16(message.id), message.payload);
}

export function encodeSubscribe(id: number, filters: { filter: string; qos: QoS }[]): Uint8Array {
	for (const { filter } of filters) {
		const problem = filterProblem(filter);
		if (problem) throw new MqttError(problem);
	}
	return packet(0x82, u16(id), ...filters.flatMap(({ filter, qos }) => [str(filter), new Uint8Array([qos])]));
}

export function encodeUnsubscribe(id: number, filters: string[]): Uint8Array {
	return packet(0xa2, u16(id), ...filters.map(str));
}

export const encodePuback = (id: number) => packet(0x40, u16(id));
export const encodePubrec = (id: number) => packet(0x50, u16(id));
export const encodePubrel = (id: number) => packet(0x62, u16(id));
export const encodePubcomp = (id: number) => packet(0x70, u16(id));
export const encodePingreq = () => packet(0xc0);
export const encodeDisconnect = () => packet(0xe0);

function decode(header: number, body: Uint8Array): Packet {
	const type = header >> 4;
	const id = () => {
		if (body.length < 2) throw new MqttError('The server sent a malformed packet.');
		return (body[0]! << 8) | body[1]!;
	};
	switch (type) {
		case 2:
			if (body.length < 2) throw new MqttError('The server sent a malformed reply to the connection.');
			return { type: 'connack', sessionPresent: !!(body[0]! & 1), code: body[1]! };
		case 3: {
			const qos = ((header >> 1) & 3) as QoS;
			if (body.length < 2) throw new MqttError('The server sent a malformed message.');
			const topicLength = (body[0]! << 8) | body[1]!;
			let at = 2 + topicLength;
			if (at + (qos ? 2 : 0) > body.length) throw new MqttError('The server sent a malformed message.');
			const topic = decoder.decode(body.subarray(2, at));
			let packetId: number | undefined;
			if (qos) {
				packetId = (body[at]! << 8) | body[at + 1]!;
				at += 2;
			}
			return {
				type: 'publish',
				topic,
				payload: body.slice(at),
				qos,
				retain: !!(header & 1),
				dup: !!(header & 8),
				id: packetId,
			};
		}
		case 4:
			return { type: 'puback', id: id() };
		case 5:
			return { type: 'pubrec', id: id() };
		case 6:
			return { type: 'pubrel', id: id() };
		case 7:
			return { type: 'pubcomp', id: id() };
		case 9:
			return { type: 'suback', id: id(), granted: [...body.subarray(2)] };
		case 11:
			return { type: 'unsuback', id: id() };
		case 13:
			return { type: 'pingresp' };
		default:
			return { type: 'other', code: type };
	}
}

/** Turns the bytes arriving on the socket into packets, however the network happens to split them. */
export class PacketReader {
	private buffer: Uint8Array = new Uint8Array();

	push(chunk: Uint8Array): Packet[] {
		if (this.buffer.length) {
			const joined = new Uint8Array(this.buffer.length + chunk.length);
			joined.set(this.buffer);
			joined.set(chunk, this.buffer.length);
			this.buffer = joined;
		} else this.buffer = chunk;
		const packets: Packet[] = [];
		let at = 0;
		for (;;) {
			if (this.buffer.length - at < 2) break;
			let length = 0;
			let scale = 1;
			let cursor = at + 1;
			let complete = false;
			for (let i = 0; i < 4 && cursor < this.buffer.length; i++) {
				const byte = this.buffer[cursor++]!;
				length += (byte & 0x7f) * scale;
				scale *= 128;
				if (!(byte & 0x80)) {
					complete = true;
					break;
				}
				if (i === 3) throw new MqttError('The server sent a packet with an invalid length.');
			}
			if (!complete || cursor + length > this.buffer.length) break;
			packets.push(decode(this.buffer[at]!, this.buffer.subarray(cursor, cursor + length)));
			at = cursor + length;
		}
		this.buffer = this.buffer.slice(at);
		return packets;
	}
}

const CONNACK: Record<number, string> = {
	1: 'The server doesn’t support this version of MQTT (3.1.1).',
	2: 'The server rejected the client id.',
	3: 'The MQTT service is unavailable right now.',
	4: 'The username or password is malformed.',
	5: 'Not authorised: check the username and password.',
};

/** What a CONNACK return code means, or "" for success. */
export function connackProblem(code: number): string {
	return code === 0 ? '' : (CONNACK[code] ?? `The server refused the connection (code ${code}).`);
}

export function randomClientId(random: () => number = Math.random): string {
	let id = 'tooli-';
	for (let i = 0; i < 8; i++) id += Math.floor(random() * 36).toString(36);
	return id;
}
