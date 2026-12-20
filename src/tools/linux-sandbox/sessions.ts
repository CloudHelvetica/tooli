/**
 * Saved sandbox sessions: a machine's state (v86's save_state) with what the page needs to
 * resume it, gzipped into one file, ".tooli-linux". The page keeps one in IndexedDB and can
 * save it as a file to resume elsewhere. A state only resumes with the image build that made it
 * (the same v86 and guest scripts), which `image` records.
 */

const MAGIC = 'TOOLI-LINUX 1\n';
export const EXTENSION = '.tooli-linux';

export interface SessionInfo {
	/** The image build's folder id (LinuxImage.path), which must match to resume. */
	image: string;
	memoryMB: number;
	savedAt: number;
	/** The terminal's contents, from xterm's serialize addon. */
	screen: string;
}

export interface Session extends SessionInfo {
	state: ArrayBuffer;
}

export class SessionError extends Error {}

async function gzip(parts: BlobPart[], format: 'compress' | 'decompress'): Promise<Blob> {
	const stream = new Blob(parts).stream();
	const piped =
		format === 'compress'
			? stream.pipeThrough(new CompressionStream('gzip'))
			: stream.pipeThrough(new DecompressionStream('gzip'));
	return new Response(piped).blob();
}

export async function encodeSession(session: Session): Promise<Blob> {
	const { state, ...info } = session;
	const header = `${MAGIC}${JSON.stringify(info)}\n`;
	return gzip([header, state], 'compress');
}

export async function decodeSession(file: Blob): Promise<Session> {
	let bytes: Uint8Array;
	try {
		bytes = new Uint8Array(await (await gzip([file], 'decompress')).arrayBuffer());
	} catch {
		throw new SessionError('This is not a saved Linux sandbox session.');
	}
	const decoder = new TextDecoder();
	if (decoder.decode(bytes.subarray(0, MAGIC.length)) !== MAGIC)
		throw new SessionError('This is not a saved Linux sandbox session.');
	const end = bytes.indexOf(0x0a, MAGIC.length);
	if (end < 0) throw new SessionError('This saved session is damaged.');
	const info = JSON.parse(decoder.decode(bytes.subarray(MAGIC.length, end))) as SessionInfo;
	return { ...info, state: bytes.slice(end + 1).buffer };
}

/** The folder id in a LinuxImage path, "vendor/linux/<id>/". */
export const imageId = (path: string) => path.split('/').filter(Boolean).pop() ?? '';

// One session in IndexedDB: its info, for showing without reading the state, and the file.
const DB = 'tooli-linux-sandbox';
const STORE = 'sessions';
const KEY = 'saved';

interface Stored {
	info: SessionInfo;
	size: number;
	file: Blob;
}

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const db = await open();
	try {
		return await new Promise<T>((resolve, reject) => {
			const transaction = db.transaction(STORE, mode);
			const request = work(transaction.objectStore(STORE));
			transaction.oncomplete = () => resolve(request.result);
			transaction.onerror = () => reject(transaction.error ?? request.error);
			transaction.onabort = () => reject(transaction.error ?? new Error('Saving was cancelled.'));
		});
	} finally {
		db.close();
	}
}

export async function storeSession(file: Blob, info: SessionInfo): Promise<void> {
	// Ask the browser not to clear it when space runs low; it may say no, which is fine.
	void navigator.storage?.persist?.().catch(() => false);
	await run('readwrite', (store) => store.put({ info, size: file.size, file } satisfies Stored, KEY));
}

export async function storedSession(): Promise<(SessionInfo & { size: number; file: Blob }) | undefined> {
	try {
		const stored = await run<Stored | undefined>('readonly', (store) => store.get(KEY));
		return stored && { ...stored.info, size: stored.size, file: stored.file };
	} catch {
		return undefined;
	}
}

export async function forgetSession(): Promise<void> {
	await run('readwrite', (store) => store.delete(KEY));
}
