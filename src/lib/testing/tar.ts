/**
 * Builds tar archives for unit tests: ustar headers with correct checksums, plus GNU long-name
 * and pax extended headers on request.
 */
import { concatBytes } from '../zip';

export interface TarSpec {
	name: string;
	/** File contents; a string is UTF-8 encoded. Omit for directories and links. */
	data?: Uint8Array | string;
	/** "0" file (default), "5" directory, "2" symlink, "1" hard link. */
	flag?: string;
	linkname?: string;
	mode?: number;
	/** How to store a name over 100 bytes: a pax "x" header (default) or a GNU "L" header. */
	longName?: 'pax' | 'gnu';
}

const encoder = new TextEncoder();

function header(name: string, size: number, flag: string, linkname: string, mode: number): Uint8Array {
	const block = new Uint8Array(512);
	const put = (text: string, offset: number, length: number) =>
		block.set(encoder.encode(text).subarray(0, length), offset);
	const octal = (value: number, offset: number, length: number) =>
		put(value.toString(8).padStart(length - 1, '0'), offset, length - 1);
	put(name, 0, 100);
	octal(mode, 100, 8);
	octal(0, 108, 8);
	octal(0, 116, 8);
	octal(size, 124, 12);
	octal(0, 136, 12);
	block.fill(32, 148, 156);
	block[156] = flag.charCodeAt(0);
	put(linkname, 157, 100);
	put('ustar', 257, 6);
	put('00', 263, 2);
	const sum = block.reduce((total, byte) => total + byte, 0);
	put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
	return block;
}

function padded(data: Uint8Array): Uint8Array {
	const out = new Uint8Array(Math.ceil(data.length / 512) * 512);
	out.set(data);
	return out;
}

function paxRecord(key: string, value: string): string {
	const body = ` ${key}=${value}\n`;
	let length = body.length + 1;
	while (String(length).length + body.length !== length) length = String(length).length + body.length;
	return `${length}${body}`;
}

export function makeTar(entries: TarSpec[], { end = true }: { end?: boolean } = {}): Uint8Array {
	const parts: Uint8Array[] = [];
	for (const entry of entries) {
		const data =
			typeof entry.data === 'string' ? encoder.encode(entry.data) : (entry.data ?? new Uint8Array());
		const flag = entry.flag ?? '0';
		const mode = entry.mode ?? (flag === '5' ? 0o755 : 0o644);
		let name = entry.name;
		if (encoder.encode(name).length > 100) {
			if (entry.longName === 'gnu') {
				const long = encoder.encode(`${name}\0`);
				parts.push(header('././@LongLink', long.length, 'L', '', 0), padded(long));
			} else {
				const records = encoder.encode(paxRecord('path', name));
				parts.push(header('PaxHeaders/long', records.length, 'x', '', 0o644), padded(records));
			}
			name = name.slice(0, 100);
		}
		parts.push(header(name, data.length, flag, entry.linkname ?? '', mode), padded(data));
	}
	if (end) parts.push(new Uint8Array(1024));
	return concatBytes(parts);
}
