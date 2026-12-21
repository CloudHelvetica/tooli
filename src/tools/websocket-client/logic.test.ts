import { describe, expect, it } from 'vitest';
import {
	byteLength,
	clock,
	closeText,
	encodeMessage,
	exportLog,
	parseProtocols,
	showPayload,
	urlProblem,
} from './logic';
import {
	connackProblem,
	encodeConnect,
	encodeDisconnect,
	encodePingreq,
	encodePuback,
	encodePublish,
	encodeSubscribe,
	encodeUnsubscribe,
	filterProblem,
	MqttError,
	PacketReader,
	randomClientId,
	topicMatches,
	topicProblem,
} from './mqtt';

const text = (s: string) => new TextEncoder().encode(s);

describe('addresses and messages', () => {
	it('checks addresses', () => {
		expect(urlProblem('wss://example.com/socket', 'https:')).toBe('');
		expect(urlProblem('ws://localhost:8080', 'https:')).toBe('');
		expect(urlProblem('ws://127.0.0.1:1883/mqtt', 'https:')).toBe('');
		expect(urlProblem('ws://example.com', 'https:')).toMatch(/block unencrypted/);
		expect(urlProblem('ws://example.com', 'http:')).toBe('');
		expect(urlProblem('https://example.com/ws?x=1', 'https:')).toMatch(/Try wss:\/\/example\.com\/ws\?x=1/);
		expect(urlProblem('example.com', 'https:')).toMatch(/complete address/);
		expect(urlProblem('', 'https:')).toMatch(/Type the server/);
		expect(urlProblem('wss://example.com/#x', 'https:')).toMatch(/#/);
	});

	it('parses subprotocols', () => {
		expect(parseProtocols('mqtt, graphql-ws')).toEqual(['mqtt', 'graphql-ws']);
		expect(parseProtocols('')).toEqual([]);
		expect(() => parseProtocols('a b a')).toThrow(/only once/);
		expect(() => parseProtocols('bad/name')).toThrow(/valid/);
	});

	it('encodes what was typed', () => {
		expect(encodeMessage('héllo', 'text')).toBe('héllo');
		expect(encodeMessage('{ "a": [1, 2] }', 'json')).toBe('{"a":[1,2]}');
		expect(() => encodeMessage('{a}', 'json')).toThrow(/valid JSON/);
		expect([...(encodeMessage('DE ad 0xBE,EF', 'hex') as Uint8Array)]).toEqual([0xde, 0xad, 0xbe, 0xef]);
		expect(() => encodeMessage('abc', 'hex')).toThrow(/pairs/);
		expect([...(encodeMessage('3q2-7w==', 'base64') as Uint8Array)]).toEqual([0xde, 0xad, 0xbe, 0xef]);
		expect(() => encodeMessage('***', 'base64')).toThrow(/Base64/);
	});

	it('shows payloads as text, JSON or hex', () => {
		expect(showPayload('plain', true)).toEqual({ kind: 'text', text: 'plain' });
		expect(showPayload('{"a":1}', true)).toEqual({ kind: 'json', text: '{\n  "a": 1\n}' });
		expect(showPayload('{"a":1}', false)).toEqual({ kind: 'text', text: '{"a":1}' });
		expect(showPayload('{not json', true).kind).toBe('text');
		expect(showPayload(text('21.5'), true)).toEqual({ kind: 'text', text: '21.5' });
		expect(showPayload(new Uint8Array([0xff, 0x00, 0x10]), true)).toEqual({
			kind: 'binary',
			text: 'ff 00 10',
		});
		expect(showPayload(new Uint8Array([0x41, 0x00, 0x42]), true).kind).toBe('binary');
		expect(showPayload('x'.repeat(100), false, 10).text).toBe(`${'x'.repeat(10)} …`);
		expect(byteLength('é')).toBe(2);
	});

	it('explains close codes and exports the log', () => {
		expect(closeText(1000, '')).toBe('Code 1000: closed normally');
		expect(closeText(1006, '')).toMatch(/dropped/);
		expect(closeText(4001, 'bye')).toBe('Code 4001: a code defined by the application — “bye”');
		const time = new Date(2026, 0, 1, 9, 5, 3, 7);
		expect(clock(time)).toBe('09:05:03.007');
		expect(
			exportLog([
				{ time, direction: 'note', text: 'Connected' },
				{ time, direction: 'out', text: 'ping' },
				{ time, direction: 'in', text: '21.5', topic: 'room/temp' },
			]),
		).toBe('09:05:03.007 • Connected\n09:05:03.007 → ping\n09:05:03.007 ← [room/temp] 21.5');
	});
});

describe('MQTT packets', () => {
	it('encodes CONNECT', () => {
		const bytes = encodeConnect({ clientId: 'abc', keepAlive: 60, clean: true });
		expect([...bytes]).toEqual([
			0x10, 15, 0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0x02, 0, 60, 0, 3, 0x61, 0x62, 0x63,
		]);
		const auth = encodeConnect({ clientId: 'c', username: 'u', password: 'p', keepAlive: 0, clean: false });
		expect(auth[9]).toBe(0xc0);
		expect([...auth.subarray(12)]).toEqual([0, 1, 0x63, 0, 1, 0x75, 0, 1, 0x70]);
		expect(() => encodeConnect({ clientId: 'c', password: 'p', keepAlive: 0, clean: true })).toThrow(
			MqttError,
		);
		expect(() => encodeConnect({ clientId: '', keepAlive: 0, clean: false })).toThrow(/fresh session/);
	});

	it('encodes PUBLISH, SUBSCRIBE and the small packets', () => {
		expect([...encodePublish({ topic: 'a/b', payload: text('hi'), qos: 0, retain: false })]).toEqual([
			0x30, 7, 0, 3, 0x61, 0x2f, 0x62, 0x68, 0x69,
		]);
		expect([...encodePublish({ topic: 'a', payload: text('x'), qos: 1, retain: true, id: 10 })]).toEqual([
			0x33, 6, 0, 1, 0x61, 0, 10, 0x78,
		]);
		expect(() => encodePublish({ topic: 'a/#', payload: text(''), qos: 0, retain: false })).toThrow(
			/wildcards/,
		);
		expect(() => encodePublish({ topic: 'a', payload: text(''), qos: 1, retain: false })).toThrow(
			/packet id/,
		);
		expect([...encodeSubscribe(1, [{ filter: 'a/#', qos: 1 }])]).toEqual([
			0x82, 8, 0, 1, 0, 3, 0x61, 0x2f, 0x23, 1,
		]);
		expect([...encodeUnsubscribe(2, ['a'])]).toEqual([0xa2, 5, 0, 2, 0, 1, 0x61]);
		expect([...encodePuback(258)]).toEqual([0x40, 2, 1, 2]);
		expect([...encodePingreq()]).toEqual([0xc0, 0]);
		expect([...encodeDisconnect()]).toEqual([0xe0, 0]);
	});

	it('uses multi-byte lengths for larger packets', () => {
		const bytes = encodePublish({ topic: 't', payload: new Uint8Array(200), qos: 0, retain: false });
		expect([...bytes.subarray(0, 3)]).toEqual([0x30, 0xcb, 0x01]);
		expect(bytes.length).toBe(3 + 203);
	});

	it('decodes packets however the bytes are split', () => {
		const stream = new Uint8Array([
			0x20,
			2,
			1,
			0, // CONNACK, session present
			0x90,
			3,
			0,
			1,
			1, // SUBACK id 1 granted QoS 1
			...encodePublish({ topic: 'room/temp', payload: text('21.5'), qos: 1, retain: true, id: 7 }),
			...encodePublish({ topic: 'big', payload: new Uint8Array(300).fill(9), qos: 0, retain: false }),
			0xd0,
			0, // PINGRESP
		]);
		for (const size of [1, 2, 5, 64, stream.length]) {
			const reader = new PacketReader();
			const packets = [];
			for (let i = 0; i < stream.length; i += size) packets.push(...reader.push(stream.slice(i, i + size)));
			expect(packets).toHaveLength(5);
			expect(packets[0]).toEqual({ type: 'connack', sessionPresent: true, code: 0 });
			expect(packets[1]).toEqual({ type: 'suback', id: 1, granted: [1] });
			expect(packets[2]).toMatchObject({ type: 'publish', topic: 'room/temp', qos: 1, retain: true, id: 7 });
			expect(new TextDecoder().decode((packets[2] as { payload: Uint8Array }).payload)).toBe('21.5');
			expect((packets[3] as { payload: Uint8Array }).payload).toHaveLength(300);
			expect(packets[4]).toEqual({ type: 'pingresp' });
		}
	});

	it('rejects malformed packets', () => {
		expect(() => new PacketReader().push(new Uint8Array([0x30, 0xff, 0xff, 0xff, 0xff, 1]))).toThrow(
			MqttError,
		);
		expect(() => new PacketReader().push(new Uint8Array([0x30, 1, 0]))).toThrow(/malformed/);
		expect(() => new PacketReader().push(new Uint8Array([0x20, 1, 0]))).toThrow(/malformed/);
	});

	it('validates and matches topics', () => {
		expect(topicProblem('a/b')).toBe('');
		expect(topicProblem('')).toMatch(/Type a topic/);
		expect(filterProblem('sensors/+/temp')).toBe('');
		expect(filterProblem('#')).toBe('');
		expect(filterProblem('sensors/#/x')).toMatch(/last one/);
		expect(filterProblem('sensors/a+/x')).toMatch(/whole level/);
		expect(topicMatches('a/#', 'a/b/c')).toBe(true);
		expect(topicMatches('a/#', 'a')).toBe(true);
		expect(topicMatches('a/+/c', 'a/b/c')).toBe(true);
		expect(topicMatches('a/+', 'a/b/c')).toBe(false);
		expect(topicMatches('a/b', 'a/b')).toBe(true);
		expect(topicMatches('a/b', 'a')).toBe(false);
		expect(topicMatches('#', '$SYS/uptime')).toBe(false);
		expect(topicMatches('$SYS/#', '$SYS/uptime')).toBe(true);
	});

	it('explains refusals and makes client ids', () => {
		expect(connackProblem(0)).toBe('');
		expect(connackProblem(5)).toMatch(/username and password/);
		expect(connackProblem(42)).toMatch(/code 42/);
		expect(randomClientId(() => 0.5)).toBe('tooli-iiiiiiii');
	});
});
