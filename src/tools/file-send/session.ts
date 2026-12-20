/**
 * One connection's conversation (browser only): offering files and text, accepting them, and
 * streaming file bytes with a SHA-256 check. Either side can send at any time.
 */
import {
	decodeFrame,
	encodeChunk,
	encodeControl,
	safeFileName,
	streamingHash,
	type Control,
	type FileInfo,
} from './logic';
import type { Link } from './transport';

export type TransferState =
	'asking' | 'waiting' | 'sending' | 'receiving' | 'done' | 'declined' | 'cancelled' | 'failed';

export interface Transfer {
	id: string;
	direction: 'out' | 'in';
	files: FileInfo[];
	total: number;
	done: number;
	state: TransferState;
	started: number;
	/** The file being sent or received. */
	index: number;
	error?: string;
	/** Received files kept in memory, ready to save. */
	results: { name: string; blob: Blob; verified: boolean }[];
	/** Received files written straight to a folder. */
	saved: { name: string; verified: boolean }[];
}

export interface SessionEvents {
	change(transfer: Transfer): void;
	text(text: string, direction: 'in' | 'out'): void;
	hello(name: string): void;
	close(): void;
}

type Sink = {
	write(data: Uint8Array): Promise<void>;
	finish(): Promise<{ blob?: Blob }>;
	abort(): Promise<void>;
};

type Dir = FileSystemDirectoryHandle;

const newId = () => crypto.randomUUID().slice(0, 18);

/** Collects chunks in memory, folding them into Blobs as it goes so the browser can page them out. */
function memorySink(type: string): Sink {
	const blobs: Blob[] = [];
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	const flush = () => {
		if (pending.length) blobs.push(new Blob(pending as Uint8Array<ArrayBuffer>[]));
		pending = [];
		pendingBytes = 0;
	};
	return {
		async write(data) {
			pending.push(data.slice());
			pendingBytes += data.length;
			if (pendingBytes >= 16 * 1024 * 1024) flush();
		},
		async finish() {
			flush();
			return { blob: new Blob(blobs, { type }) };
		},
		async abort() {
			blobs.length = 0;
			pending = [];
		},
	};
}

async function uniqueHandle(dir: Dir, name: string): Promise<{ name: string; handle: FileSystemFileHandle }> {
	const dot = name.lastIndexOf('.');
	const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
	for (let n = 0; n < 1000; n++) {
		const candidate = n ? `${base} (${n})${ext}` : name;
		try {
			await dir.getFileHandle(candidate);
		} catch {
			return { name: candidate, handle: await dir.getFileHandle(candidate, { create: true }) };
		}
	}
	throw new Error(`Couldn’t find a free name for ${name}.`);
}

async function folderSink(dir: Dir, name: string): Promise<{ sink: Sink; name: string }> {
	const { name: actual, handle } = await uniqueHandle(dir, name);
	const writable = await handle.createWritable();
	return {
		name: actual,
		sink: {
			write: (data) => writable.write(data as Uint8Array<ArrayBuffer>),
			async finish() {
				await writable.close();
				return {};
			},
			async abort() {
				await writable.abort().catch(() => {});
				await dir.removeEntry(actual).catch(() => {});
			},
		},
	};
}

export class Session {
	readonly transfers = new Map<string, Transfer>();
	private outgoing = new Map<string, File[]>();
	private incoming: {
		transfer: Transfer;
		dir: Dir | null;
		sink: Sink | null;
		name: string;
		hash: ReturnType<typeof streamingHash>;
		fileDone: number;
	} | null = null;
	private queue: Promise<void> = Promise.resolve();
	private sendQueue: Promise<void> = Promise.resolve();
	private pendingAccept = new Map<string, Dir | null>();
	closed = false;

	constructor(
		private link: Link,
		private on: SessionEvents,
	) {
		link.onFrame = (frame) => {
			this.queue = this.queue.then(() => this.receive(frame)).catch((error) => this.failIncoming(error));
		};
		link.onClose = () => {
			if (this.closed) return;
			this.closed = true;
			for (const t of this.transfers.values()) {
				if (['asking', 'waiting', 'sending', 'receiving'].includes(t.state)) {
					t.state = 'failed';
					t.error = 'The other device disconnected.';
					this.on.change(t);
				}
			}
			void this.incoming?.sink?.abort();
			this.incoming = null;
			this.on.close();
		};
	}

	private control(message: Control): Promise<void> {
		return this.link.send(encodeControl(message));
	}

	hello(name: string): void {
		void this.control({ t: 'hello', name });
	}

	async sendText(text: string): Promise<void> {
		await this.control({ t: 'text', id: newId(), text });
		this.on.text(text, 'out');
	}

	offer(files: File[]): Transfer {
		const transfer: Transfer = {
			id: newId(),
			direction: 'out',
			files: files.map((f) => ({ name: f.name, size: f.size, type: f.type })),
			total: files.reduce((sum, f) => sum + f.size, 0),
			done: 0,
			state: 'waiting',
			started: 0,
			index: 0,
			results: [],
			saved: [],
		};
		this.transfers.set(transfer.id, transfer);
		this.outgoing.set(transfer.id, files);
		this.on.change(transfer);
		void this.control({ t: 'offer', id: transfer.id, files: transfer.files }).catch((e) =>
			this.fail(transfer, e),
		);
		return transfer;
	}

	/** Accept an offer, keeping files in memory (`dir` null) or writing them into a folder. */
	accept(id: string, dir: Dir | null): void {
		const t = this.transfers.get(id);
		if (!t || t.state !== 'asking') return;
		this.pendingAccept.set(id, dir);
		t.state = 'receiving';
		t.started = performance.now();
		this.on.change(t);
		void this.control({ t: 'reply', id, ok: true });
	}

	decline(id: string): void {
		const t = this.transfers.get(id);
		if (!t || t.state !== 'asking') return;
		t.state = 'declined';
		this.on.change(t);
		void this.control({ t: 'reply', id, ok: false });
	}

	cancel(id: string): void {
		const t = this.transfers.get(id);
		if (!t || !['asking', 'waiting', 'sending', 'receiving'].includes(t.state)) return;
		t.state = 'cancelled';
		this.on.change(t);
		if (this.incoming?.transfer === t) {
			void this.incoming.sink?.abort();
			this.incoming = null;
		}
		void this.control({ t: 'cancel', id }).catch(() => {});
	}

	close(): void {
		this.link.close();
		this.link.onClose();
	}

	private fail(t: Transfer, error: unknown): void {
		if (['done', 'cancelled', 'declined'].includes(t.state)) return;
		t.state = 'failed';
		t.error = error instanceof Error ? error.message : String(error);
		this.on.change(t);
	}

	private failIncoming(error: unknown): void {
		const current = this.incoming;
		if (!current) return;
		this.incoming = null;
		void current.sink?.abort();
		this.fail(current.transfer, error);
		void this.control({ t: 'cancel', id: current.transfer.id }).catch(() => {});
	}

	private async stream(t: Transfer): Promise<void> {
		const files = this.outgoing.get(t.id)!;
		t.state = 'sending';
		t.started = performance.now();
		this.on.change(t);
		let lastPaint = 0;
		for (let index = 0; index < files.length; index++) {
			if (t.state !== 'sending') return;
			t.index = index;
			await this.control({ t: 'file', id: t.id, index });
			const hash = streamingHash();
			const reader = files[index]!.stream().getReader();
			try {
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					for (let at = 0; at < value.length; at += this.link.chunkSize) {
						if (t.state !== 'sending') return;
						const piece = value.subarray(at, at + this.link.chunkSize);
						hash.update(piece);
						await this.link.send(encodeChunk(piece));
						t.done += piece.length;
						const now = performance.now();
						if (now - lastPaint > 200) {
							lastPaint = now;
							this.on.change(t);
						}
					}
				}
			} catch (error) {
				throw error instanceof DOMException && error.name === 'NotReadableError'
					? new Error(`Couldn’t read ${files[index]!.name}. Was it moved or changed?`)
					: error;
			} finally {
				reader.releaseLock();
			}
			await this.control({ t: 'end', id: t.id, index, sha256: hash.hex() });
		}
		t.state = 'done';
		this.on.change(t);
		this.outgoing.delete(t.id);
	}

	private async receive(frame: Uint8Array): Promise<void> {
		const parsed = decodeFrame(frame);
		if (!parsed) return;
		if (parsed.kind === 'chunk') {
			const current = this.incoming;
			if (!current?.sink) return;
			current.hash.update(parsed.data);
			await current.sink.write(parsed.data);
			current.fileDone += parsed.data.length;
			const t = current.transfer;
			const info = t.files[t.index]!;
			if (current.fileDone > info.size)
				throw new Error('The other device sent more data than it said it would.');
			t.done += parsed.data.length;
			this.on.change(t);
			return;
		}
		const m = parsed.message;
		switch (m.t) {
			case 'hello':
				this.on.hello(m.name);
				return;
			case 'text':
				this.on.text(m.text, 'in');
				return;
			case 'offer': {
				if (this.transfers.has(m.id)) return;
				const t: Transfer = {
					id: m.id,
					direction: 'in',
					files: m.files,
					total: m.files.reduce((sum, f) => sum + f.size, 0),
					done: 0,
					state: 'asking',
					started: 0,
					index: 0,
					results: [],
					saved: [],
				};
				this.transfers.set(t.id, t);
				this.on.change(t);
				return;
			}
			case 'reply': {
				const t = this.transfers.get(m.id);
				if (!t || t.direction !== 'out' || t.state !== 'waiting') return;
				if (!m.ok) {
					t.state = 'declined';
					this.on.change(t);
					this.outgoing.delete(t.id);
					return;
				}
				// Sends run one after another, so two transfers never interleave their chunks.
				this.sendQueue = this.sendQueue.then(() => this.stream(t).catch((e) => this.fail(t, e)));
				return;
			}
			case 'cancel': {
				const t = this.transfers.get(m.id);
				if (!t || !['asking', 'waiting', 'sending', 'receiving'].includes(t.state)) return;
				t.state = 'cancelled';
				t.error = 'The other device cancelled.';
				this.on.change(t);
				if (this.incoming?.transfer === t) {
					await this.incoming.sink?.abort();
					this.incoming = null;
				}
				return;
			}
			case 'file': {
				const t = this.transfers.get(m.id);
				if (!t || t.direction !== 'in' || t.state !== 'receiving' || m.index >= t.files.length) return;
				const dir = this.pendingAccept.get(t.id) ?? null;
				t.index = m.index;
				const info = t.files[m.index]!;
				const name = safeFileName(info.name);
				if (dir) {
					const { sink, name: actual } = await folderSink(dir, name);
					this.incoming = { transfer: t, dir, sink, name: actual, hash: streamingHash(), fileDone: 0 };
				} else {
					this.incoming = {
						transfer: t,
						dir,
						sink: memorySink(info.type),
						name,
						hash: streamingHash(),
						fileDone: 0,
					};
				}
				return;
			}
			case 'end': {
				const current = this.incoming;
				if (!current || current.transfer.id !== m.id || current.transfer.index !== m.index) return;
				const t = current.transfer;
				const info = t.files[m.index]!;
				if (current.fileDone !== info.size) throw new Error(`${info.name} arrived incomplete.`);
				const verified = current.hash.hex() === m.sha256;
				if (!verified) throw new Error(`${info.name} arrived damaged (its checksum doesn’t match).`);
				const { blob } = await current.sink!.finish();
				if (blob) t.results.push({ name: current.name, blob, verified });
				else t.saved.push({ name: current.name, verified });
				this.incoming = null;
				if (m.index === t.files.length - 1) {
					t.state = 'done';
					this.pendingAccept.delete(t.id);
				}
				this.on.change(t);
				return;
			}
		}
	}
}
