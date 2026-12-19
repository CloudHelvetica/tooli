/**
 * ZIP reader: lists an archive's entries from its central directory and extracts single files.
 * Reads only the parts it needs (`ByteSource`), so multi-gigabyte archives open instantly.
 * Handles ZIP64, UTF-8 and legacy (CP437) names, Info-ZIP Unicode paths, data prepended to the
 * archive (self-extractors) and flags what is unsafe to extract. Inflates with the platform's
 * DecompressionStream and checks every CRC. Pure apart from that stream (Node and browsers).
 */
import { crc32 } from './zip';

/** Random access to the archive's bytes. */
export interface ByteSource {
	size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
}

export function bytesSource(bytes: Uint8Array): ByteSource {
	return { size: bytes.length, read: async (offset, length) => bytes.subarray(offset, offset + length) };
}

/** A Blob or File as a source: only the requested slices are read into memory. */
export function blobSource(blob: Blob): ByteSource {
	return {
		size: blob.size,
		read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
	};
}

export type Encryption = 'none' | 'zipcrypto' | 'aes' | 'strong';

export interface ZipItem {
	/** Path exactly as stored (decoded), e.g. "docs/readme.txt" or "assets/". */
	name: string;
	directory: boolean;
	symlink: boolean;
	size: number;
	compressedSize: number;
	/** Compression method id: 0 stored, 8 deflate, 12 bzip2, 14 LZMA, 93 Zstandard… */
	method: number;
	crc: number;
	encryption: Encryption;
	modified?: Date;
	comment: string;
	/** Offset of the local file header (after any prepended data is accounted for). */
	offset: number;
	/** Reasons this entry's path is unsafe to extract as-is. */
	unsafe: string[];
	/** General-purpose flags (bit 3: sizes follow the data in a data descriptor). */
	flags: number;
	/** The entry's raw central directory record, for tools that rewrite the archive (see zip-edit). */
	record: Uint8Array;
}

export interface ZipArchive {
	items: ZipItem[];
	comment: string;
	zip64: boolean;
	/** Bytes before the archive proper (e.g. a self-extractor's program). */
	prefix: number;
	/** Problems with the archive as a whole: overlapping entries, bomb-like ratios… */
	warnings: string[];
}

export const METHOD_NAMES: Record<number, string> = {
	0: 'Stored',
	1: 'Shrunk',
	6: 'Imploded',
	8: 'Deflate',
	9: 'Deflate64',
	12: 'BZIP2',
	14: 'LZMA',
	93: 'Zstandard',
	95: 'XZ',
	98: 'PPMd',
	99: 'AES',
};

export const methodName = (method: number) => METHOD_NAMES[method] ?? `Method ${method}`;
export const canExtract = (item: ZipItem) =>
	!item.directory && item.encryption === 'none' && (item.method === 0 || item.method === 8);

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const MAX_COMMENT = 0xffff;
const MAX_ENTRIES = 1_000_000;
/** Ratios above this (uncompressed ÷ compressed) are unusual outside zip bombs. */
export const BOMB_RATIO = 1000;
/** Total uncompressed size worth a warning. */
export const LARGE_TOTAL = 4 * 1024 ** 3;

const damaged = (detail: string) => new Error(`This ZIP file is damaged or incomplete (${detail}).`);

// Code page 437, the default for ZIP names without the UTF-8 flag: bytes 0x80–0xFF.
const CP437 =
	'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/**
 * Decode a stored name. UTF-8 when flagged; otherwise UTF-8 if it is valid UTF-8 (macOS and
 * Linux tools write UTF-8 without setting the flag), else code page 437.
 */
export function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
	if (utf8Flag || bytes.every((b) => b < 0x80)) return new TextDecoder().decode(bytes);
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return Array.from(bytes, (b) => (b < 0x80 ? String.fromCharCode(b) : CP437[b - 0x80])).join('');
	}
}

/** Why a path would be dangerous to extract: it could write outside the target folder. */
export function unsafeReasons(name: string): string[] {
	const reasons: string[] = [];
	const path = name.replace(/\\/g, '/');
	if (/^\//.test(path) || /^[a-zA-Z]:/.test(path)) reasons.push('absolute path');
	if (path.split('/').includes('..')) reasons.push('goes up a folder (../)');
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f]/.test(name)) reasons.push('control characters in the name');
	return reasons;
}

/** A path that is safe to extract: forward slashes, no drive, no "..", no empty segments. */
export function safePath(name: string): string {
	const parts = name
		.replace(/\\/g, '/')
		.replace(/^[a-zA-Z]:/, '')
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f]/g, '_')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..');
	return parts.join('/');
}

function dosDate(date: number, time: number): Date | undefined {
	if (!date) return undefined;
	const day = date & 31;
	const month = (date >> 5) & 15;
	if (!day || !month || month > 12) return undefined;
	return new Date(1980 + (date >> 9), month - 1, day, time >> 11, (time >> 5) & 63, (time & 31) * 2);
}

interface Extra {
	zip64?: { size?: number; compressedSize?: number; offset?: number };
	unicodePath?: { crc: number; name: string };
	mtime?: Date;
	aes?: { method: number };
}

function parseExtra(extra: Uint8Array, need: { size: boolean; compressed: boolean; offset: boolean }): Extra {
	const out: Extra = {};
	const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
	let at = 0;
	while (at + 4 <= extra.length) {
		const id = view.getUint16(at, true);
		const length = view.getUint16(at + 2, true);
		const start = at + 4;
		const end = start + length;
		if (end > extra.length) break;
		if (id === 0x0001) {
			// ZIP64: only the fields that were 0xFFFFFFFF in the header, in this order.
			const zip64: NonNullable<Extra['zip64']> = {};
			let p = start;
			const next = () => {
				if (p + 8 > end) return undefined;
				const value = Number(view.getBigUint64(p, true));
				p += 8;
				return value;
			};
			if (need.size) zip64.size = next();
			if (need.compressed) zip64.compressedSize = next();
			if (need.offset) zip64.offset = next();
			out.zip64 = zip64;
		} else if (id === 0x7075 && length >= 5 && extra[start] === 1) {
			out.unicodePath = {
				crc: view.getUint32(start + 1, true),
				name: new TextDecoder().decode(extra.subarray(start + 5, end)),
			};
		} else if (id === 0x5455 && length >= 5 && extra[start]! & 1) {
			out.mtime = new Date(view.getInt32(start + 1, true) * 1000);
		} else if (id === 0x9901 && length >= 7) {
			out.aes = { method: view.getUint16(start + 5, true) };
		}
		at = end;
	}
	return out;
}

/**
 * Find the end-of-central-directory record in the final 64 KB: preferably one whose comment
 * ends exactly at the end of the file, else the last that fits (some tools append junk).
 */
async function findEnd(
	source: ByteSource,
): Promise<{ at: number; record: DataView; tail: Uint8Array; tailStart: number }> {
	if (source.size < 22) throw new Error('This is not a ZIP file (it is too small).');
	const tailStart = Math.max(0, source.size - 22 - MAX_COMMENT);
	const tail = await source.read(tailStart, source.size - tailStart);
	const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
	let fallback: number | undefined;
	for (let i = tail.length - 22; i >= 0; i--) {
		if (view.getUint32(i, true) !== SIG_END) continue;
		const stop = i + 22 + view.getUint16(i + 20, true);
		if (stop > tail.length) continue;
		if (stop === tail.length) {
			fallback = i;
			break;
		}
		fallback ??= i;
	}
	if (fallback !== undefined) {
		return {
			at: tailStart + fallback,
			record: new DataView(tail.buffer, tail.byteOffset + fallback, 22),
			tail,
			tailStart,
		};
	}
	const head = await source.read(0, 4);
	const isLocal =
		head.length === 4 && new DataView(head.buffer, head.byteOffset).getUint32(0, true) === SIG_LOCAL;
	throw isLocal ? damaged('its table of contents is missing') : new Error('This is not a ZIP file.');
}

/** Read the archive's table of contents. */
export async function readZip(source: ByteSource): Promise<ZipArchive> {
	const end = await findEnd(source);
	const rec = end.record;
	const commentLength = rec.getUint16(20, true);
	const commentStart = end.at - end.tailStart + 22;
	const comment = decodeName(end.tail.subarray(commentStart, commentStart + commentLength), false);
	if (rec.getUint16(4, true) !== 0 && rec.getUint16(4, true) !== 0xffff) {
		throw new Error('This is one part of a split (multi-volume) ZIP. Join the parts first.');
	}
	let count = rec.getUint16(10, true);
	let cdSize = rec.getUint32(12, true);
	let cdOffset = rec.getUint32(16, true);
	let zip64 = false;
	let recordStart = end.at; // where the central directory must end

	if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
		const locatorAt = end.at - 20;
		if (locatorAt >= 0) {
			const locator = await source.read(locatorAt, 20);
			const lv = new DataView(locator.buffer, locator.byteOffset, 20);
			if (lv.getUint32(0, true) === SIG_LOCATOR64) {
				let recordAt = Number(lv.getBigUint64(8, true));
				// With prepended data the stored offset is too small; the record sits just before the locator.
				const probe = async (at: number) => {
					if (at < 0 || at + 56 > source.size) return undefined;
					const r = await source.read(at, 56);
					const v = new DataView(r.buffer, r.byteOffset, 56);
					return v.getUint32(0, true) === SIG_END64 ? v : undefined;
				};
				let v = await probe(recordAt);
				if (!v) {
					for (let at = locatorAt - 56; at >= Math.max(0, locatorAt - 56 - 4096) && !v; at--) {
						v = await probe(at);
						if (v) recordAt = at;
					}
				}
				if (!v) throw damaged('its ZIP64 record is missing');
				zip64 = true;
				count = Number(v.getBigUint64(32, true));
				cdSize = Number(v.getBigUint64(40, true));
				cdOffset = Number(v.getBigUint64(48, true));
				recordStart = recordAt;
			}
		}
	}
	if (!zip64 && end.at >= 20 + 56) {
		// Some writers (PyTorch, for one) add a ZIP64 record even when no field needs it. The
		// central directory then ends where that record starts, not at the end record.
		const tail = await source.read(end.at - 20 - 56, 76);
		const tv = new DataView(tail.buffer, tail.byteOffset, 76);
		if (tv.getUint32(56, true) === SIG_LOCATOR64 && tv.getUint32(0, true) === SIG_END64)
			recordStart = end.at - 20 - 56;
	}
	if (count > MAX_ENTRIES) throw new Error('This ZIP lists more files than can be shown (over a million).');

	// Data prepended to the archive shifts every offset by the same amount.
	const prefix = recordStart - (cdOffset + cdSize);
	if (prefix < 0 || cdSize > source.size) throw damaged('its table of contents points outside the file');
	const cd = await source.read(cdOffset + prefix, cdSize);
	const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);

	const items: ZipItem[] = [];
	let at = 0;
	for (let n = 0; n < count; n++) {
		if (at + 46 > cd.length || view.getUint32(at, true) !== SIG_CENTRAL) {
			throw damaged(`entry ${n + 1} of ${count} is unreadable`);
		}
		const flags = view.getUint16(at + 8, true);
		let method = view.getUint16(at + 10, true);
		const time = view.getUint16(at + 12, true);
		const date = view.getUint16(at + 14, true);
		const crc = view.getUint32(at + 16, true);
		let compressedSize = view.getUint32(at + 20, true);
		let size = view.getUint32(at + 24, true);
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLen = view.getUint16(at + 32, true);
		const madeBy = view.getUint16(at + 4, true) >> 8;
		const external = view.getUint32(at + 38, true);
		let offset = view.getUint32(at + 42, true);
		const nameStart = at + 46;
		const next = nameStart + nameLength + extraLength + commentLen;
		if (next > cd.length) throw damaged(`entry ${n + 1} is cut short`);
		const rawName = cd.subarray(nameStart, nameStart + nameLength);
		const extra = parseExtra(cd.subarray(nameStart + nameLength, nameStart + nameLength + extraLength), {
			size: size === 0xffffffff,
			compressed: compressedSize === 0xffffffff,
			offset: offset === 0xffffffff,
		});
		size = extra.zip64?.size ?? size;
		compressedSize = extra.zip64?.compressedSize ?? compressedSize;
		offset = (extra.zip64?.offset ?? offset) + prefix;
		let name = decodeName(rawName, (flags & 0x0800) !== 0);
		if (extra.unicodePath && extra.unicodePath.crc === crc32(rawName)) name = extra.unicodePath.name;
		let encryption: Encryption = 'none';
		if (flags & 1) encryption = flags & 0x40 ? 'strong' : method === 99 ? 'aes' : 'zipcrypto';
		if (method === 99 && extra.aes) method = extra.aes.method;
		const unixMode = madeBy === 3 ? external >>> 16 : 0;
		const directory = name.endsWith('/') || name.endsWith('\\') || (unixMode & 0o170000) === 0o040000;
		const symlink = (unixMode & 0o170000) === 0o120000;
		const unsafe = unsafeReasons(name);
		if (symlink) unsafe.push('symbolic link');
		items.push({
			name,
			directory,
			symlink,
			size,
			compressedSize,
			method,
			crc,
			encryption,
			modified: extra.mtime ?? dosDate(date, time),
			comment: decodeName(cd.subarray(nameStart + nameLength + extraLength, next), (flags & 0x0800) !== 0),
			offset,
			unsafe,
			flags,
			record: cd.subarray(at, next),
		});
		at = next;
	}

	return { items, comment, zip64, prefix, warnings: archiveWarnings(items, cdOffset + prefix) };
}

/** Warnings about the archive as a whole. */
export function archiveWarnings(items: ZipItem[], cdStart: number): string[] {
	const warnings: string[] = [];
	const files = items.filter((i) => !i.directory);
	const total = files.reduce((sum, i) => sum + i.size, 0);
	const packed = files.reduce((sum, i) => sum + i.compressedSize, 0);
	if (total >= LARGE_TOTAL) {
		warnings.push(
			`It expands to ${(total / 1024 ** 3).toFixed(1)} GB. Make sure you have the space before extracting it all.`,
		);
	}
	const bombs = files.filter(
		(i) => i.compressedSize > 0 && i.size / i.compressedSize > BOMB_RATIO && i.size > 1024 ** 2,
	);
	if (bombs.length || (packed > 0 && total / packed > BOMB_RATIO && total > 100 * 1024 ** 2)) {
		warnings.push(
			`Some files expand more than ${BOMB_RATIO}× (${bombs.length || files.length} of them). Real files rarely compress that well: this may be a zip bomb, made to fill your disk when extracted.`,
		);
	}
	// Entries whose data overlaps another's: a trick used by zip bombs and to hide content.
	const sorted = [...files].sort((a, b) => a.offset - b.offset);
	let overlapping = 0;
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1]!;
		if (sorted[i]!.offset < prev.offset + 30 + prev.compressedSize) overlapping++;
	}
	if (overlapping) {
		warnings.push(
			`${overlapping} ${overlapping === 1 ? 'entry shares' : 'entries share'} data with another. Normal ZIP tools never do this: it is a zip-bomb or file-hiding trick.`,
		);
	}
	if (sorted.some((i) => i.offset >= cdStart))
		warnings.push('Some entries point past the table of contents.');
	const unsafe = items.filter((i) => i.unsafe.length).length;
	if (unsafe) {
		warnings.push(
			`${unsafe} ${unsafe === 1 ? 'path is' : 'paths are'} unsafe (absolute, "../" or links): extracting with a careless tool could write files outside the target folder. Downloads here use cleaned paths.`,
		);
	}
	const lower = new Map<string, number>();
	for (const item of items) lower.set(item.name.toLowerCase(), (lower.get(item.name.toLowerCase()) ?? 0) + 1);
	const duplicates = [...lower.values()].filter((n) => n > 1).length;
	if (duplicates) {
		warnings.push(
			`${duplicates} ${duplicates === 1 ? 'name appears' : 'names appear'} more than once: extracting would overwrite files.`,
		);
	}
	return warnings;
}

/** Where an entry's compressed data starts, from its local header. */
async function dataStart(source: ByteSource, item: ZipItem): Promise<number> {
	if (item.offset < 0 || item.offset + 30 > source.size)
		throw damaged(`"${item.name}" points outside the file`);
	const header = await source.read(item.offset, 30);
	const view = new DataView(header.buffer, header.byteOffset, 30);
	if (view.getUint32(0, true) !== SIG_LOCAL) throw damaged(`"${item.name}" has no file header`);
	const start = item.offset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
	if (start + item.compressedSize > source.size) throw damaged(`"${item.name}" is cut short`);
	return start;
}

/** Inflate raw DEFLATE data, refusing to produce more than `limit` bytes. */
export async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'));
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.length;
			if (length > limit) {
				await reader.cancel();
				throw new Error('It expands to more than its stated size, so extraction was stopped.');
			}
			chunks.push(value);
		}
	} catch (err) {
		if (err instanceof Error && err.message.startsWith('It expands')) throw err;
		throw new Error('Its compressed data is corrupt.');
	}
	const out = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

/** Extract one file, checking its size and CRC-32. */
export async function extract(source: ByteSource, item: ZipItem): Promise<Uint8Array> {
	if (item.directory) return new Uint8Array();
	if (item.encryption !== 'none')
		throw new Error(`"${item.name}" is password-protected, which isn't supported.`);
	if (item.method !== 0 && item.method !== 8) {
		throw new Error(
			`"${item.name}" uses ${methodName(item.method)} compression, which browsers can't unpack.`,
		);
	}
	if (item.size > 2 ** 31)
		throw new Error(`"${item.name}" is too large to extract in a browser tab (over 2 GB).`);
	const start = await dataStart(source, item);
	const packed = await source.read(start, item.compressedSize);
	let data: Uint8Array;
	try {
		data = item.method === 0 ? packed : await inflateRaw(packed, item.size);
	} catch (err) {
		throw new Error(`"${item.name}": ${err instanceof Error ? err.message : String(err)}`);
	}
	if (data.length !== item.size) throw new Error(`"${item.name}" is damaged: its size doesn't match.`);
	if (crc32(data) !== item.crc)
		throw new Error(`"${item.name}" is damaged: its checksum (CRC-32) doesn't match.`);
	return data;
}
