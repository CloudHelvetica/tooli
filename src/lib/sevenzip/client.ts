/**
 * The page's side of the 7-Zip worker. Browser only. 7-Zip's WebAssembly (1.7 MB) is served
 * from this site (see vendorAssets in astro.config.ts) and loaded the first time it's needed.
 */
import { url } from '~/lib/url';
import type { CreateOptions } from './listing';
import type { Extracted, Request, Response } from './worker';

export type { ArchiveEntry, ArchiveListing, CreateOptions } from './listing';
export type { Extracted } from './worker';

/** A failed command. `needsPassword` is set when the archive turned out to be encrypted. */
export class SevenZipError extends Error {
	constructor(
		message: string,
		readonly needsPassword = false,
	) {
		super(message);
	}
}

type Body<T> = T extends Request ? Omit<T, 'id' | 'wasm'> : never;

let worker: Worker | undefined;
let next = 0;
const pending = new Map<number, (response: Response) => void>();

function start(): Worker {
	const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
	w.addEventListener('message', (event: MessageEvent<Response>) => {
		pending.get(event.data.id)?.(event.data);
		pending.delete(event.data.id);
	});
	w.addEventListener('error', (event) => {
		event.preventDefault();
		for (const [id, resolve] of pending)
			resolve({ id, ok: false, error: '7-Zip stopped: the file may be too large for this browser tab.' });
		pending.clear();
		worker?.terminate();
		worker = undefined;
	});
	return w;
}

async function call(body: Body<Request>): Promise<Extract<Response, { ok: true }>> {
	worker ??= start();
	const id = ++next;
	const response = await new Promise<Response>((resolve) => {
		pending.set(id, resolve);
		worker!.postMessage({ ...body, id, wasm: url('/vendor/7zip/7zz.wasm') } as Request);
	});
	if (!response.ok) throw new SevenZipError(response.error, response.needsPassword ?? false);
	return response;
}

export async function listArchive(file: File, password = '') {
	return (await call({ type: 'list', file, password })).listing!;
}

export async function extractFiles(
	file: File,
	password: string,
	paths: string[] | 'all',
): Promise<Extracted[]> {
	return (await call({ type: 'extract', file, password, paths })).files ?? [];
}

export async function createArchive(
	files: { path: string; file: File }[],
	options: CreateOptions,
): Promise<Uint8Array> {
	return (await call({ type: 'create', files, options })).archive!;
}
