/**
 * Minimal ZIP writer for "download all" buttons and ZIP-based formats. Files are stored, not
 * compressed, by default: JPEG, PNG, WebP and PDF output is already compressed, so deflating
 * again would cost time for nothing. Text such as XML can be deflated first with `deflate()`.
 */

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

/** CRC-32 (IEEE 802.3), as used by ZIP and PNG. */
export function crc32(bytes: Uint8Array, seed = 0): number {
	let crc = ~seed >>> 0;
	for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
	return ~crc >>> 0;
}

export interface ZipEntry {
	/** Path inside the archive, e.g. "photo.jpg". Use forward slashes for folders. */
	name: string;
	data: Uint8Array;
	/** Modification time recorded in the archive (default: now). */
	date?: Date;
	/** `data` compressed with `deflate()`; written instead of `data` when it is smaller. */
	deflated?: Uint8Array;
}

/** Raw DEFLATE with the platform's CompressionStream (browsers and Node), for `ZipEntry.deflated`. */
export async function deflate(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

const MAX_32 = 0xffffffff;

function dosDateTime(date: Date): { time: number; day: number } {
	const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
		day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

interface Header {
	name: Uint8Array;
	crc: number;
	/** Uncompressed size. */
	size: number;
	date: Date;
	/** 0 stored (default) or 8 deflated, with the stored bytes' length in `packed`. */
	method?: 0 | 8;
	packed?: number;
}

/** The local header and central directory record of a stored or deflated entry. */
function headers(
	{ name, crc, size, date, method = 0, packed = size }: Header,
	offset: number,
): { local: Uint8Array; central: Uint8Array } {
	if (size > MAX_32 || offset > MAX_32) throw new Error('The ZIP would be larger than 4 GB.');
	const { time, day } = dosDateTime(date);

	const local = new Uint8Array(30 + name.length);
	const lv = new DataView(local.buffer);
	lv.setUint32(0, 0x04034b50, true);
	lv.setUint16(4, 20, true); // version needed
	lv.setUint16(6, 0x0800, true); // UTF-8 names
	lv.setUint16(8, method, true); // 0 stored, 8 deflated
	lv.setUint16(10, time, true);
	lv.setUint16(12, day, true);
	lv.setUint32(14, crc, true);
	lv.setUint32(18, packed, true);
	lv.setUint32(22, size, true);
	lv.setUint16(26, name.length, true);
	local.set(name, 30);

	const central = new Uint8Array(46 + name.length);
	const cv = new DataView(central.buffer);
	cv.setUint32(0, 0x02014b50, true);
	cv.setUint16(4, 20, true); // version made by
	cv.setUint16(6, 20, true); // version needed
	cv.setUint16(8, 0x0800, true);
	cv.setUint16(10, method, true);
	cv.setUint16(12, time, true);
	cv.setUint16(14, day, true);
	cv.setUint32(16, crc, true);
	cv.setUint32(20, packed, true);
	cv.setUint32(24, size, true);
	cv.setUint16(28, name.length, true);
	cv.setUint32(42, offset, true);
	central.set(name, 46);
	return { local, central };
}

function endRecord(count: number, centralSize: number, offset: number): Uint8Array {
	if (offset + centralSize > MAX_32) throw new Error('The ZIP would be larger than 4 GB.');
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, count, true);
	ev.setUint16(10, count, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	return end;
}

/** Build a ZIP archive (stored or deflated entries, UTF-8 names, no ZIP64). */
export function createZip(entries: ZipEntry[]): Uint8Array {
	if (entries.length > 0xffff) throw new Error('Too many files for one ZIP (limit: 65,535).');
	const encoder = new TextEncoder();
	const now = new Date();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const size = entry.data.length;
		const packed = entry.deflated && entry.deflated.length < size ? entry.deflated : entry.data;
		const { local, central } = headers(
			{
				name: encoder.encode(entry.name),
				crc: crc32(entry.data),
				size,
				date: entry.date ?? now,
				method: packed === entry.data ? 0 : 8,
				packed: packed.length,
			},
			offset,
		);
		locals.push(local, packed);
		centrals.push(central);
		offset += local.length + packed.length;
	}

	const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
	return concatBytes([...locals, ...centrals, endRecord(entries.length, centralSize, offset)]);
}

export interface ZipBlobEntry {
	name: string;
	data: Blob;
	date?: Date;
}

/** CRC-32 of a Blob, read in chunks. */
export async function crc32Blob(blob: Blob, onChunk?: (bytes: number) => void): Promise<number> {
	let crc = 0;
	const reader = blob.stream().getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return crc;
		crc = crc32(value, crc);
		onChunk?.(value.length);
	}
}

/**
 * Like `createZip`, for files too large to hold in memory: each Blob is read once in chunks for its
 * CRC, and the archive is assembled as a Blob that refers to the files rather than copying them.
 * `onProgress` receives the share of bytes read so far (0–1).
 */
export async function createZipBlob(
	entries: ZipBlobEntry[],
	onProgress?: (fraction: number) => void,
): Promise<Blob> {
	if (entries.length > 0xffff) throw new Error('Too many files for one ZIP (limit: 65,535).');
	const encoder = new TextEncoder();
	const now = new Date();
	const total = entries.reduce((sum, e) => sum + e.data.size, 0);
	// Not BlobPart: the MCP server type-checks this file without the DOM types.
	const parts: (Uint8Array<ArrayBuffer> | Blob)[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	let read = 0;

	for (const entry of entries) {
		const crc = await crc32Blob(entry.data, (bytes) => {
			read += bytes;
			onProgress?.(total ? read / total : 1);
		});
		const { local, central } = headers(
			{ name: encoder.encode(entry.name), crc, size: entry.data.size, date: entry.date ?? now },
			offset,
		);
		parts.push(local as Uint8Array<ArrayBuffer>, entry.data);
		centrals.push(central);
		offset += local.length + entry.data.size;
	}

	const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
	const end = endRecord(entries.length, centralSize, offset);
	return new Blob([...parts, ...(centrals as Uint8Array<ArrayBuffer>[]), end as Uint8Array<ArrayBuffer>], {
		type: 'application/zip',
	});
}

/** Join byte arrays into one. */
export function concatBytes(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
