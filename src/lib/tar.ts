/**
 * Tar reader: walks a POSIX (ustar/pax) or GNU tar archive held in memory. Each entry keeps its
 * byte range in the archive, extended headers included, so an archive can be filtered or merged
 * by copying entries as they are, without re-encoding them. Pure (Node and browsers).
 */

export type TarType = 'file' | 'directory' | 'symlink' | 'hardlink' | 'other';

export interface TarEntry {
	/** Path as stored, without a leading "./" or a trailing "/". */
	name: string;
	type: TarType;
	/** The raw type flag, e.g. "0", "5", "2". */
	flag: string;
	mode: number;
	size: number;
	/** Target of a symlink or hard link. */
	linkname: string;
	/** The entry's bytes in the archive: its first header (extended ones included) to the end of its padded data. */
	start: number;
	end: number;
	/** The file's contents: a view into the archive, not a copy. */
	data: Uint8Array;
}

export class TarError extends Error {}

const BLOCK = 512;
const decoder = new TextDecoder();

export function text(block: Uint8Array, from: number, to: number): string {
	const field = block.subarray(from, to);
	const nul = field.indexOf(0);
	return decoder.decode(nul < 0 ? field : field.subarray(0, nul));
}

/** Numeric fields are octal text, or big-endian binary when the top bit is set (GNU, for big values). */
export function number(block: Uint8Array, from: number, to: number): number {
	if (block[from]! & 0x80) {
		let value = block[from]! & 0x7f;
		for (let i = from + 1; i < to; i++) value = value * 256 + block[i]!;
		return value;
	}
	const digits = text(block, from, to).trim();
	return digits ? parseInt(digits, 8) : 0;
}

export function checksumOk(block: Uint8Array): boolean {
	const stored = number(block, 148, 156);
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : block[i]!;
	return sum === stored;
}

/** Parses pax records ("<length> <key>=<value>\n"). */
export function paxRecords(data: Uint8Array): Record<string, string> {
	const records: Record<string, string> = {};
	let offset = 0;
	while (offset < data.length) {
		const space = data.indexOf(0x20, offset);
		if (space < 0) break;
		const length = parseInt(decoder.decode(data.subarray(offset, space)), 10);
		if (!(length > 0)) break;
		const record = decoder.decode(data.subarray(space + 1, offset + length - 1));
		const equals = record.indexOf('=');
		if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1);
		offset += length;
	}
	return records;
}

export function typeOf(flag: string): TarType {
	if (flag === '0' || flag === '' || flag === '7') return 'file';
	if (flag === '5') return 'directory';
	if (flag === '2') return 'symlink';
	if (flag === '1') return 'hardlink';
	return 'other';
}

export function cleanPath(path: string): string {
	return path.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
}

/** True if the bytes start with a tar header (checked by its checksum). */
export function isTar(bytes: Uint8Array): boolean {
	return bytes.length >= BLOCK && checksumOk(bytes.subarray(0, BLOCK));
}

/** Yields every entry. Throws TarError if the data isn't a tar archive or is cut short. */
export function* readTar(bytes: Uint8Array): Generator<TarEntry> {
	let offset = 0;
	let start = 0;
	let longName: string | undefined;
	let longLink: string | undefined;
	let pax: Record<string, string> = {};
	while (offset + BLOCK <= bytes.length) {
		const header = bytes.subarray(offset, offset + BLOCK);
		if (header.every((byte) => byte === 0)) return;
		if (!checksumOk(header)) {
			throw new TarError(
				offset === 0 ? 'This is not a tar archive.' : `Corrupt tar header at byte ${offset}.`,
			);
		}
		const flag = header[156] ? String.fromCharCode(header[156]) : '';
		let size = number(header, 124, 136);
		if (pax.size !== undefined && flag !== 'x' && flag !== 'g') size = Number(pax.size);
		const dataStart = offset + BLOCK;
		const dataEnd = dataStart + size;
		if (dataEnd > bytes.length) throw new TarError('The tar archive is cut short.');
		const data = bytes.subarray(dataStart, dataEnd);
		offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

		// Extended headers describe the entry that follows them.
		if (flag === 'L') longName = text(data, 0, data.length);
		else if (flag === 'K') longLink = text(data, 0, data.length);
		else if (flag === 'x') pax = { ...pax, ...paxRecords(data) };
		else if (flag === 'g') start = offset; // global headers apply to the whole archive; not part of an entry
		if (flag === 'L' || flag === 'K' || flag === 'x' || flag === 'g') continue;

		const magic = text(header, 257, 263);
		const prefix = magic === 'ustar' ? text(header, 345, 500) : '';
		const stored = prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100);
		yield {
			name: cleanPath(pax.path ?? longName ?? stored),
			type: typeOf(flag),
			flag,
			mode: number(header, 100, 108) & 0o7777,
			size,
			linkname: pax.linkpath ?? longLink ?? text(header, 157, 257),
			start,
			end: Math.min(offset, bytes.length),
			data,
		};
		start = offset;
		longName = undefined;
		longLink = undefined;
		pax = {};
	}
}

/** The two empty blocks that end an archive. */
export const TAR_END = new Uint8Array(BLOCK * 2);
