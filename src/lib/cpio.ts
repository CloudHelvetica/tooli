/**
 * cpio "newc" writer: the archive format Linux unpacks into memory at boot (initramfs).
 * Unlike tar, it can hold device nodes without root privileges, which a boot image needs for
 * /dev/console. Pure (Node and browsers).
 */

export const S_IFDIR = 0o040000;
export const S_IFREG = 0o100000;
export const S_IFLNK = 0o120000;
export const S_IFCHR = 0o020000;

export interface CpioEntry {
	/** Path without a leading slash, e.g. "etc/inittab". Parent folders must come first. */
	name: string;
	/** File type and permission bits, e.g. S_IFREG | 0o644. */
	mode: number;
	/** File contents, or a symlink's target. */
	data?: Uint8Array;
	mtime?: number;
	/** Device numbers, for S_IFCHR nodes. */
	major?: number;
	minor?: number;
}

const encoder = new TextEncoder();

const hex = (value: number) => value.toString(16).padStart(8, '0');
const pad4 = (length: number) => (4 - (length % 4)) % 4;

/** Builds an archive, ending with the TRAILER!!! entry. */
export function writeCpio(entries: Iterable<CpioEntry>): Uint8Array {
	const parts: Uint8Array[] = [];
	let total = 0;
	const push = (part: Uint8Array) => {
		parts.push(part);
		total += part.length;
	};
	let inode = 1;
	const write = (entry: CpioEntry) => {
		const name = encoder.encode(`${entry.name}\0`);
		const data = entry.data ?? new Uint8Array();
		const fields = [
			inode++,
			entry.mode,
			0, // uid
			0, // gid
			(entry.mode & 0o170000) === S_IFDIR ? 2 : 1, // nlink
			entry.mtime ?? 0,
			data.length,
			0, // dev major
			0, // dev minor
			entry.major ?? 0,
			entry.minor ?? 0,
			name.length,
			0, // checksum (unused by "070701")
		];
		push(encoder.encode(`070701${fields.map(hex).join('')}`));
		push(name);
		push(new Uint8Array(pad4(110 + name.length)));
		push(data);
		push(new Uint8Array(pad4(data.length)));
	};
	for (const entry of entries) write(entry);
	write({ name: 'TRAILER!!!', mode: 0 });
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** Reads a newc archive (for tests and for taking files out of other initramfs images). */
export function* readCpio(bytes: Uint8Array): Generator<{ name: string; mode: number; data: Uint8Array }> {
	const decoder = new TextDecoder();
	let offset = 0;
	while (offset + 110 <= bytes.length) {
		const header = decoder.decode(bytes.subarray(offset, offset + 110));
		if (!header.startsWith('070701') && !header.startsWith('070702')) {
			throw new Error(`Not a newc cpio archive at byte ${offset}.`);
		}
		const field = (index: number) => parseInt(header.slice(6 + index * 8, 14 + index * 8), 16);
		const mode = field(1);
		const size = field(6);
		const nameSize = field(11);
		const name = decoder.decode(bytes.subarray(offset + 110, offset + 110 + nameSize - 1));
		offset += 110 + nameSize;
		offset += pad4(offset);
		const data = bytes.subarray(offset, offset + size);
		offset += size;
		offset += pad4(offset);
		if (name === 'TRAILER!!!') return;
		yield { name, mode, data };
	}
}
