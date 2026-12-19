/**
 * The page's side of the file channel to the sandbox (the guest side is guest/agent): a byte
 * stream over the emulator's second virtio console. Messages to the guest are one line,
 * "OP SIZE MODE PATH", followed by SIZE bytes; the guest answers "OK path" or "ERR path: why".
 * Downloads come the other way as "SEND SIZE - NAME" and SIZE bytes, and the guest asks the page
 * to fetch things with "GET TOKEN KIND ARG" (see guest/get). Pure: the emulator glue
 * calls `pull()` when the guest has room and `receive()` with what it sends.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type Operation = 'FILE' | 'UNTAR' | 'SIZE' | 'TIME';

export function header(op: Operation, size: number, mode: string, path: string): Uint8Array {
	if (/[\r\n]/.test(path)) throw new Error('A path cannot contain line breaks.');
	return encoder.encode(`${op} ${size} ${mode} ${path}\n`);
}

/** A file name that is safe to save or to put in /root: no folders, no control characters. */
export function safeName(name: string, fallback = 'file'): string {
	const base = name.split(/[\\/]/).pop() ?? '';
	// eslint-disable-next-line no-control-regex
	const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
	return clean && clean !== '.' && clean !== '..' ? clean : fallback;
}

interface Outgoing {
	parts: Uint8Array[];
	total: number;
	sent: number;
	onProgress?: (sent: number, total: number) => void;
}

interface Pending {
	path: string;
	resolve: () => void;
	reject: (error: Error) => void;
}

export interface ChannelEvents {
	/** The guest sent a file (via `download`). */
	download?: (name: string, data: Uint8Array) => void;
	/** Progress of an incoming download. */
	downloadProgress?: (name: string, received: number, total: number) => void;
	/**
	 * The guest asked for something (`apk` packages, a URL). The page answers by writing files,
	 * then `answer(token, error?)`.
	 */
	get?: (token: string, kind: string, arg: string) => void;
}

export class Channel {
	private outgoing: Outgoing[] = [];
	private part = 0;
	private offset = 0;
	private pending: Pending[] = [];
	private line: number[] = [];
	private incoming?: { name: string; total: number; chunks: Uint8Array[]; received: number };
	private readyResolve!: () => void;
	/** Resolves when the guest's agent has started. */
	readonly ready = new Promise<void>((resolve) => (this.readyResolve = resolve));

	constructor(private events: ChannelEvents = {}) {}

	/** True while there are bytes waiting to go to the guest. */
	get busy(): boolean {
		return this.outgoing.length > 0;
	}

	/**
	 * Queues a message and resolves when the guest confirms it (FILE and UNTAR), or rejects with
	 * the guest's reason. `data` is the payload, possibly in several pieces.
	 */
	request(
		op: 'FILE' | 'UNTAR',
		mode: string,
		path: string,
		data: Uint8Array[],
		onProgress?: (sent: number, total: number) => void,
	): Promise<void> {
		const size = data.reduce((sum, part) => sum + part.length, 0);
		this.queue([header(op, size, mode, path), ...data], onProgress);
		return new Promise((resolve, reject) => this.pending.push({ path, resolve, reject }));
	}

	/** True when nothing is on its way in either direction, so the machine can be saved. */
	get idle(): boolean {
		return !this.busy && this.pending.length === 0 && !this.incoming && this.line.length === 0;
	}

	/** For a machine resumed from a saved state, whose agent said READY before it was saved. */
	markReady(): void {
		this.readyResolve();
	}

	/** Sets the guest's clock (seconds since 1970), e.g. after resuming a saved machine. */
	setTime(seconds: number): void {
		this.queue([header('TIME', 0, '-', String(Math.floor(seconds)))]);
	}

	/**
	 * Tells the guest a GET is finished: guest/get waits for this file. Queued after the files
	 * that answer it, and the agent handles messages in order, so they are written first.
	 */
	answer(token: string, error?: string): Promise<void> {
		if (!/^[\w.-]+$/.test(token)) return Promise.reject(new Error(`Bad token ${token}`));
		const body = error ? `ERR ${error.replace(/[\r\n]+/g, ' ')}\n` : 'OK\n';
		return this.request('FILE', '644', `/run/tooli/get/${token}`, [encoder.encode(body)]);
	}

	/** Tells the guest the terminal's size. */
	resize(cols: number, rows: number): void {
		this.queue([header('SIZE', 0, '-', `${Math.max(1, cols | 0)}x${Math.max(1, rows | 0)}`)]);
	}

	private queue(parts: Uint8Array[], onProgress?: (sent: number, total: number) => void) {
		const total = parts.reduce((sum, part) => sum + part.length, 0);
		// Every message has a header, so it is never empty.
		this.outgoing.push({ parts: parts.filter((part) => part.length > 0), total, sent: 0, onProgress });
	}

	/** The next bytes for the guest, at most `max` of them; undefined when there is nothing to send. */
	pull(max: number): Uint8Array | undefined {
		const message = this.outgoing[0];
		if (!message || max <= 0) return undefined;
		const part = message.parts[this.part]!;
		const chunk = part.subarray(this.offset, this.offset + max);
		this.offset += chunk.length;
		if (this.offset >= part.length) {
			this.part++;
			this.offset = 0;
		}
		message.sent += chunk.length;
		message.onProgress?.(message.sent, message.total);
		// Messages leave the queue as soon as their last byte is taken, so `busy` means "has bytes".
		if (this.part >= message.parts.length) {
			this.outgoing.shift();
			this.part = 0;
		}
		return chunk;
	}

	/** Bytes from the guest. */
	receive(bytes: Uint8Array): void {
		let i = 0;
		while (i < bytes.length) {
			const incoming = this.incoming;
			if (incoming) {
				const chunk = bytes.slice(i, i + (incoming.total - incoming.received));
				incoming.chunks.push(chunk);
				incoming.received += chunk.length;
				i += chunk.length;
				this.events.downloadProgress?.(incoming.name, incoming.received, incoming.total);
				if (incoming.received >= incoming.total) this.finishDownload();
				continue;
			}
			const byte = bytes[i++]!;
			if (byte !== 0x0a) {
				this.line.push(byte);
				continue;
			}
			const text = decoder.decode(Uint8Array.from(this.line));
			this.line = [];
			this.handleLine(text);
		}
	}

	private handleLine(text: string) {
		const send = /^SEND (\d+) \S+ (.*)$/.exec(text);
		if (send) {
			this.incoming = {
				name: safeName(send[2]!, 'download'),
				total: Number(send[1]),
				chunks: [],
				received: 0,
			};
			if (this.incoming.total === 0) this.finishDownload();
			return;
		}
		const get = /^GET (\S+) (\S+) ?(.*)$/.exec(text);
		if (get) {
			this.events.get?.(get[1]!, get[2]!, get[3]!);
			return;
		}
		if (text === 'READY') {
			this.readyResolve();
			return;
		}
		const reply = /^(OK|ERR) (.*)$/.exec(text);
		if (!reply) return;
		const [, status, rest] = reply;
		const index = this.pending.findIndex((p) => rest === p.path || rest!.startsWith(`${p.path}: `));
		const pending = index >= 0 ? this.pending.splice(index, 1)[0] : this.pending.shift();
		if (!pending) return;
		if (status === 'OK') pending.resolve();
		else pending.reject(new Error(rest!.slice(pending.path.length + 2) || 'The sandbox reported an error.'));
	}

	private finishDownload() {
		const { name, chunks, total } = this.incoming!;
		this.incoming = undefined;
		const data = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			data.set(chunk, offset);
			offset += chunk.length;
		}
		this.events.download?.(name, data);
	}

	/** Fails everything still waiting, e.g. when the machine is turned off. */
	close(reason = 'The sandbox stopped.'): void {
		for (const pending of this.pending.splice(0)) pending.reject(new Error(reason));
		this.outgoing = [];
		this.part = 0;
		this.offset = 0;
		this.incoming = undefined;
		this.line = [];
	}
}
