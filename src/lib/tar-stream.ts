/**
 * Walks a tar archive without holding it in memory: entry by entry from a `Blob` (skipping over
 * file contents) or from a stream such as a gzipped layer being inflated. Yields what each entry
 * is and where its contents sit, so one file can be fetched later. Pure (Node and browsers).
 */
import { checksumOk, cleanPath, number, paxRecords, TarError, text, typeOf, type TarType } from './tar';

export interface TarItem {
	/** Path as stored, without a leading "./" or a trailing "/". */
	name: string;
	type: TarType;
	mode: number;
	size: number;
	/** Target of a symlink or hard link. */
	linkname: string;
	/** Seconds since 1970, or 0. */
	mtime: number;
	/** Where the contents start in the (uncompressed) archive. */
	offset: number;
}

/** Sequential access to bytes: read some, or skip some without looking. */
export interface ByteCursor {
	/** The next `length` bytes, or fewer at the end of the data. */
	read(length: number): Promise<Uint8Array>;
	skip(length: number): Promise<void>;
}

/** A cursor over a Blob: skipping costs nothing, and small reads share one larger read. */
export function blobCursor(blob: Blob, window = 256 * 1024): ByteCursor {
	let position = 0;
	let cache = new Uint8Array();
	let cacheStart = 0;
	return {
		async read(length) {
			const end = Math.min(blob.size, position + length);
			if (position < cacheStart || end > cacheStart + cache.length) {
				cacheStart = position;
				cache = new Uint8Array(await blob.slice(position, Math.max(end, position + window)).arrayBuffer());
			}
			const out = cache.subarray(position - cacheStart, end - cacheStart);
			position = end;
			return out;
		},
		async skip(length) {
			position += length;
		},
	};
}

/** A cursor over a stream of chunks, such as `blob.stream().pipeThrough(new DecompressionStream('gzip'))`. */
export function streamCursor(stream: ReadableStream<Uint8Array>): ByteCursor & { cancel(): Promise<void> } {
	const reader = stream.getReader();
	let chunk: Uint8Array = new Uint8Array();
	let at = 0;
	let done = false;
	const fill = async () => {
		while (at >= chunk.length && !done) {
			const next = await reader.read();
			if (next.done) done = true;
			else {
				chunk = next.value;
				at = 0;
			}
		}
	};
	return {
		async read(length) {
			const out = new Uint8Array(length);
			let filled = 0;
			while (filled < length) {
				await fill();
				if (at >= chunk.length) break;
				const take = Math.min(length - filled, chunk.length - at);
				out.set(chunk.subarray(at, at + take), filled);
				at += take;
				filled += take;
			}
			return filled === length ? out : out.subarray(0, filled);
		},
		async skip(length) {
			let left = length;
			while (left > 0) {
				await fill();
				if (at >= chunk.length) break;
				const take = Math.min(left, chunk.length - at);
				at += take;
				left -= take;
			}
		},
		cancel: () => reader.cancel().catch(() => {}),
	};
}

const BLOCK = 512;
/** Long names and pax headers are small; anything bigger is a damaged or hostile archive. */
const MAX_EXTENDED = 1024 * 1024;

/** Yields every entry of the archive behind `cursor`. Throws TarError if it isn't a tar archive. */
export async function* walkTar(cursor: ByteCursor): AsyncGenerator<TarItem> {
	let offset = 0;
	let longName: string | undefined;
	let longLink: string | undefined;
	let pax: Record<string, string> = {};
	for (;;) {
		const header = await cursor.read(BLOCK);
		if (header.length < BLOCK || header.every((byte) => byte === 0)) return;
		if (!checksumOk(header)) {
			throw new TarError(
				offset === 0 ? 'This is not a tar archive.' : `Corrupt tar header at byte ${offset}.`,
			);
		}
		offset += BLOCK;
		const flag = header[156] ? String.fromCharCode(header[156]) : '';
		let size = number(header, 124, 136);
		const extended = flag === 'L' || flag === 'K' || flag === 'x' || flag === 'g';
		if (pax.size !== undefined && !extended) size = Number(pax.size);
		const paddedSize = Math.ceil(size / BLOCK) * BLOCK;

		if (extended) {
			if (size > MAX_EXTENDED) throw new TarError('The tar archive has an oversized extended header.');
			const data = (await cursor.read(paddedSize)).subarray(0, size);
			if (data.length < size) throw new TarError('The tar archive is cut short.');
			offset += paddedSize;
			if (flag === 'L') longName = text(data, 0, data.length);
			else if (flag === 'K') longLink = text(data, 0, data.length);
			else if (flag === 'x') pax = { ...pax, ...paxRecords(data) };
			continue;
		}

		const magic = text(header, 257, 263);
		const prefix = magic === 'ustar' ? text(header, 345, 500) : '';
		const stored = prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100);
		yield {
			name: cleanPath(pax.path ?? longName ?? stored),
			type: typeOf(flag),
			mode: number(header, 100, 108) & 0o7777,
			size,
			linkname: pax.linkpath ?? longLink ?? text(header, 157, 257),
			mtime: pax.mtime !== undefined ? Math.floor(Number(pax.mtime)) : number(header, 136, 148),
			offset,
		};
		await cursor.skip(paddedSize);
		offset += paddedSize;
		longName = undefined;
		longLink = undefined;
		pax = {};
	}
}
