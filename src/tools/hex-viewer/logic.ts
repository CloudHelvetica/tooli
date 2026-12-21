/**
 * Pure helpers for the hex viewer: reading values at the cursor, searching, measuring how random
 * bytes look, pulling out text, and keeping track of edits.
 */

export interface Inspected {
	label: string;
	value: string;
}

/** Interpret the bytes at the cursor as each common type. `bytes` starts at the cursor. */
export function inspect(bytes: Uint8Array, little: boolean): Inspected[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out: Inspected[] = [];
	const has = (n: number) => bytes.length >= n;
	const float = (v: number) =>
		Number.isInteger(v) && Math.abs(v) < 1e15 ? v.toFixed(1) : String(+v.toPrecision(9));
	if (!has(1)) return out;
	const b = bytes[0]!;
	out.push({ label: 'Binary', value: b.toString(2).padStart(8, '0') });
	out.push({ label: 'Unsigned 8-bit', value: String(b) });
	out.push({ label: 'Signed 8-bit', value: String(view.getInt8(0)) });
	if (has(2)) {
		out.push({ label: 'Unsigned 16-bit', value: String(view.getUint16(0, little)) });
		out.push({ label: 'Signed 16-bit', value: String(view.getInt16(0, little)) });
	}
	if (has(4)) {
		out.push({ label: 'Unsigned 32-bit', value: String(view.getUint32(0, little)) });
		out.push({ label: 'Signed 32-bit', value: String(view.getInt32(0, little)) });
	}
	if (has(8)) {
		out.push({ label: 'Unsigned 64-bit', value: String(view.getBigUint64(0, little)) });
		out.push({ label: 'Signed 64-bit', value: String(view.getBigInt64(0, little)) });
	}
	if (has(4)) out.push({ label: 'Float 32-bit', value: float(view.getFloat32(0, little)) });
	if (has(8)) out.push({ label: 'Float 64-bit', value: float(view.getFloat64(0, little)) });
	if (has(4)) {
		const seconds = view.getUint32(0, little);
		// Only plausible dates: 1990 to 2100.
		if (seconds > 631152000 && seconds < 4102444800) {
			out.push({
				label: 'Unix time (32-bit)',
				value: new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
			});
		}
	}
	const char = utf8Char(bytes);
	if (char) out.push({ label: 'UTF-8 character', value: char });
	const leb = leb128(bytes);
	if (leb !== undefined && bytes[0]! & 0x80) out.push({ label: 'LEB128 (unsigned)', value: leb });
	return out;
}

function utf8Char(bytes: Uint8Array): string {
	const b = bytes[0]!;
	const length =
		b < 0x80 ? 1 : b >= 0xc2 && b < 0xe0 ? 2 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xf0 && b < 0xf5 ? 4 : 0;
	if (!length || bytes.length < length) return '';
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
		const code = text.codePointAt(0)!;
		const shown = code < 0x20 || code === 0x7f ? '' : `${text} `;
		return `${shown}U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
	} catch {
		return '';
	}
}

function leb128(bytes: Uint8Array): string | undefined {
	let value = 0n;
	for (let i = 0; i < Math.min(bytes.length, 10); i++) {
		value |= BigInt(bytes[i]! & 0x7f) << BigInt(7 * i);
		if (!(bytes[i]! & 0x80)) return String(value);
	}
	return undefined;
}

/** "0x1f40", "1F40h", "8000" or "1,024": a file offset typed by a person. */
export function parseOffset(input: string): number {
	const text = input.trim().replace(/[,_\s]/g, '');
	let value: number;
	if (/^0x[0-9a-f]+$/i.test(text)) value = parseInt(text.slice(2), 16);
	else if (/^[0-9a-f]+h$/i.test(text)) value = parseInt(text.slice(0, -1), 16);
	else if (/^\d+$/.test(text)) value = parseInt(text, 10);
	else if (/^[0-9a-f]+$/i.test(text)) value = parseInt(text, 16);
	else throw new Error('Type an offset such as 0x1F40 (hex) or 8000 (decimal).');
	if (!Number.isSafeInteger(value)) throw new Error('That offset is too large.');
	return value;
}

export type SearchMode = 'hex' | 'text';

/**
 * The bytes to look for. Hex mode takes pairs of digits with optional spaces, commas or 0x
 * prefixes ("DE AD be ef", "0xCA,0xFE"); text mode takes UTF-8 text.
 */
export function parsePattern(query: string, mode: SearchMode): Uint8Array {
	if (mode === 'text') {
		if (!query) throw new Error('Type some text to find.');
		return new TextEncoder().encode(query);
	}
	const digits = query.replace(/0x/gi, '').replace(/[\s,:\-]/g, '');
	if (!digits) throw new Error('Type some hex bytes to find, such as 89 50 4E 47.');
	if (/[^0-9a-f]/i.test(digits))
		throw new Error('Hex bytes use only 0-9 and A-F. Switch to Text to search for words.');
	if (digits.length % 2) throw new Error('Hex bytes come in pairs of digits: one is missing.');
	const out = new Uint8Array(digits.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
	return out;
}

/** First index of `needle` in `haystack` at or after `from`, or -1. With `ignoreCase`, ASCII letters match either case. */
export function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0, ignoreCase = false): number {
	const n = needle.length;
	if (!n) return -1;
	if (!ignoreCase) {
		const first = needle[0]!;
		const last = haystack.length - n;
		for (let i = haystack.indexOf(first, from); i >= 0 && i <= last; i = haystack.indexOf(first, i + 1)) {
			let j = 1;
			while (j < n && haystack[i + j] === needle[j]) j++;
			if (j === n) return i;
		}
		return -1;
	}
	const fold = (b: number) => (b >= 0x41 && b <= 0x5a ? b + 32 : b);
	const folded = needle.map(fold);
	for (let i = Math.max(from, 0); i <= haystack.length - n; i++) {
		let j = 0;
		while (j < n && fold(haystack[i + j]!) === folded[j]) j++;
		if (j === n) return i;
	}
	return -1;
}

/** Last index of `needle` that starts before `before`, or -1. */
export function lastIndexOfBytes(
	haystack: Uint8Array,
	needle: Uint8Array,
	before: number,
	ignoreCase = false,
): number {
	const fold = (b: number) => (ignoreCase && b >= 0x41 && b <= 0x5a ? b + 32 : b);
	const n = needle.length;
	if (!n) return -1;
	for (let i = Math.min(before - 1, haystack.length - n); i >= 0; i--) {
		let j = 0;
		while (j < n && fold(haystack[i + j]!) === fold(needle[j]!)) j++;
		if (j === n) return i;
	}
	return -1;
}

/** Shannon entropy in bits per byte: 0 for one repeated value, 8 for perfectly random bytes. */
export function entropy(bytes: Uint8Array): number {
	if (!bytes.length) return 0;
	const counts = new Uint32Array(256);
	for (let i = 0; i < bytes.length; i++) counts[bytes[i]!]!++;
	let bits = 0;
	for (let i = 0; i < 256; i++) {
		if (!counts[i]) continue;
		const p = counts[i]! / bytes.length;
		bits -= p * Math.log2(p);
	}
	return bits;
}

export function describeEntropy(bits: number): string {
	if (bits >= 7.5) return 'looks compressed or encrypted';
	if (bits >= 6) return 'dense data or machine code';
	if (bits >= 3.5) return 'text or structured data';
	if (bits > 0.05) return 'very repetitive';
	return 'a single repeated byte';
}

export interface FoundString {
	offset: number;
	text: string;
	encoding: 'ASCII' | 'UTF-16';
}

/**
 * Runs of printable characters at least `min` long, like the Unix `strings` command, in both
 * ASCII and UTF-16 (little-endian, as Windows programs store text). `base` is added to offsets.
 */
export function findStrings(bytes: Uint8Array, min = 5, base = 0, limit = 5000): FoundString[] {
	const out: FoundString[] = [];
	const printable = (b: number) => (b >= 0x20 && b < 0x7f) || b === 0x09;
	let start = -1;
	for (let i = 0; i <= bytes.length && out.length < limit; i++) {
		if (i < bytes.length && printable(bytes[i]!)) {
			if (start < 0) start = i;
			continue;
		}
		if (start >= 0 && i - start >= min) {
			out.push({
				offset: base + start,
				text: String.fromCharCode(...bytes.subarray(start, Math.min(i, start + 512))),
				encoding: 'ASCII',
			});
		}
		start = -1;
	}
	start = -1;
	let i = 0;
	while (i + 1 < bytes.length && out.length < limit * 2) {
		if (printable(bytes[i]!) && bytes[i + 1] === 0) {
			if (start < 0) start = i;
			i += 2;
			continue;
		}
		if (start >= 0 && (i - start) / 2 >= min) {
			let text = '';
			for (let j = start; j < Math.min(i, start + 1024); j += 2) text += String.fromCharCode(bytes[j]!);
			out.push({ offset: base + start, text, encoding: 'UTF-16' });
		}
		// Step by one after a miss so strings at odd offsets are found too.
		i = start >= 0 ? i : i + 1;
		start = -1;
	}
	if (start >= 0 && (i - start) / 2 >= min) {
		let text = '';
		for (let j = start; j < Math.min(i, start + 1024); j += 2) text += String.fromCharCode(bytes[j]!);
		out.push({ offset: base + start, text, encoding: 'UTF-16' });
	}
	return out.sort((a, b) => a.offset - b.offset);
}

/** Byte edits made in the viewer: offset → new value. */
export type Patches = Map<number, number>;

/** Copy `bytes` (which start at `offset` in the file) with any edits in that range applied. */
export function applyPatches(bytes: Uint8Array, offset: number, patches: Patches): Uint8Array {
	if (!patches.size) return bytes;
	let out = bytes;
	if (patches.size < bytes.length) {
		for (const [at, value] of patches) {
			if (at < offset || at >= offset + bytes.length) continue;
			if (out === bytes) out = bytes.slice();
			out[at - offset] = value;
		}
		return out;
	}
	for (let i = 0; i < bytes.length; i++) {
		const value = patches.get(offset + i);
		if (value === undefined) continue;
		if (out === bytes) out = bytes.slice();
		out[i] = value;
	}
	return out;
}

/**
 * The pieces of the edited file: stretches of the original (as [start, end) ranges to slice out
 * of it) interleaved with runs of changed bytes.
 */
export function patchedParts(size: number, patches: Patches): ([start: number, end: number] | Uint8Array)[] {
	const offsets = [...patches.keys()].filter((o) => o >= 0 && o < size).sort((a, b) => a - b);
	const parts: ([number, number] | Uint8Array)[] = [];
	let position = 0;
	for (let i = 0; i < offsets.length;) {
		let end = i;
		while (end + 1 < offsets.length && offsets[end + 1] === offsets[end]! + 1) end++;
		const from = offsets[i]!;
		if (from > position) parts.push([position, from]);
		parts.push(Uint8Array.from(offsets.slice(i, end + 1), (o) => patches.get(o)!));
		position = offsets[end]! + 1;
		i = end + 1;
	}
	if (position < size) parts.push([position, size]);
	return parts;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase());

export function hexByte(value: number): string {
	return HEX[value]!;
}

/** The character shown for a byte in the text column. */
export function asciiChar(value: number): string {
	return value >= 0x20 && value < 0x7f ? String.fromCharCode(value) : '·';
}

export function formatOffset(offset: number, size: number): string {
	return offset
		.toString(16)
		.toUpperCase()
		.padStart(size > 0xffffffff ? 12 : 8, '0');
}

/** Bytes as text for copying: "hex" → "DE AD BE EF", "c" → "0xDE, 0xAD", "base64", or "text". */
export function formatSelection(bytes: Uint8Array, format: 'hex' | 'c' | 'base64' | 'text'): string {
	if (format === 'hex') return Array.from(bytes, hexByte).join(' ');
	if (format === 'c') return Array.from(bytes, (b) => `0x${hexByte(b)}`).join(', ');
	if (format === 'text') return new TextDecoder().decode(bytes);
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}
