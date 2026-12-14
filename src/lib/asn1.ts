/**
 * A small, bounds-checked DER (ASN.1) reader and writer: enough for X.509 certificates, CSRs and
 * keys. Every length is checked against the input, so malformed or hostile data throws a readable
 * error instead of reading out of bounds. Pure: no DOM.
 */

export const TAG = {
	BOOLEAN: 0x01,
	INTEGER: 0x02,
	BIT_STRING: 0x03,
	OCTET_STRING: 0x04,
	NULL: 0x05,
	OID: 0x06,
	UTF8_STRING: 0x0c,
	SEQUENCE: 0x10,
	SET: 0x11,
	NUMERIC_STRING: 0x12,
	PRINTABLE_STRING: 0x13,
	T61_STRING: 0x14,
	IA5_STRING: 0x16,
	UTC_TIME: 0x17,
	GENERALIZED_TIME: 0x18,
	VISIBLE_STRING: 0x1a,
	UNIVERSAL_STRING: 0x1c,
	BMP_STRING: 0x1e,
} as const;

export const CLASS = { UNIVERSAL: 0, APPLICATION: 1, CONTEXT: 2, PRIVATE: 3 } as const;

export interface Asn1 {
	/** 0 universal, 1 application, 2 context-specific, 3 private. */
	cls: number;
	constructed: boolean;
	/** Tag number within its class. */
	tag: number;
	/** The contents bytes. */
	value: Uint8Array;
	/** The whole element: header and contents. */
	der: Uint8Array;
	/** Parsed elements inside a constructed element; empty for primitive ones. */
	children: Asn1[];
}

const MAX_DEPTH = 48;

export class Asn1Error extends Error {}

function readElement(bytes: Uint8Array, start: number, end: number, depth: number): Asn1 {
	if (depth > MAX_DEPTH) throw new Asn1Error('The data is nested too deeply to be a certificate or key.');
	let pos = start;
	const need = (n: number) => {
		if (pos + n > end) throw new Asn1Error('The data is cut short (truncated DER).');
	};
	need(2);
	const first = bytes[pos++]!;
	const cls = first >> 6;
	const constructed = (first & 0x20) !== 0;
	let tag = first & 0x1f;
	if (tag === 0x1f) {
		tag = 0;
		for (let i = 0; ; i++) {
			need(1);
			const b = bytes[pos++]!;
			if (i >= 4) throw new Asn1Error('A tag number is too large.');
			tag = tag * 128 + (b & 0x7f);
			if (!(b & 0x80)) break;
		}
	}
	need(1);
	let length = bytes[pos++]!;
	if (length === 0x80) throw new Asn1Error('Indefinite lengths (BER) are not valid DER.');
	if (length > 0x80) {
		const count = length & 0x7f;
		if (count > 4) throw new Asn1Error('A length field is too large.');
		need(count);
		length = 0;
		for (let i = 0; i < count; i++) length = length * 256 + bytes[pos++]!;
	}
	if (length > end - pos) throw new Asn1Error('The data is cut short (truncated DER).');
	const value = bytes.subarray(pos, pos + length);
	const children: Asn1[] = [];
	if (constructed) {
		let at = pos;
		const stop = pos + length;
		while (at < stop) {
			const child = readElement(bytes, at, stop, depth + 1);
			children.push(child);
			at += child.der.length;
		}
	}
	return { cls, constructed, tag, value, der: bytes.subarray(start, pos + length), children };
}

/** Parse one DER element that fills `bytes` exactly. */
export function parseDer(bytes: Uint8Array): Asn1 {
	const node = readElement(bytes, 0, bytes.length, 0);
	if (node.der.length !== bytes.length) throw new Asn1Error('There is extra data after the DER structure.');
	return node;
}

/** Whether a node is the given universal type (or a context-specific `[n]` with `cls: CLASS.CONTEXT`). */
export function is(node: Asn1 | undefined, tag: number, cls: number = CLASS.UNIVERSAL): node is Asn1 {
	return node !== undefined && node.tag === tag && node.cls === cls;
}

/** Return the child at `index`, checking its type. */
export function child(node: Asn1, index: number, tag?: number, cls: number = CLASS.UNIVERSAL): Asn1 {
	const found = node.children[index];
	if (!found || (tag !== undefined && !is(found, tag, cls))) {
		throw new Asn1Error('The structure is not what was expected.');
	}
	return found;
}

/** Dotted object identifier, e.g. "1.2.840.113549.1.1.11". */
export function readOid(node: Asn1): string {
	if (!is(node, TAG.OID) || node.value.length === 0) throw new Asn1Error('Expected an object identifier.');
	const arcs: bigint[] = [];
	let value = 0n;
	for (const b of node.value) {
		value = (value << 7n) | BigInt(b & 0x7f);
		if (!(b & 0x80)) {
			arcs.push(value);
			value = 0n;
		}
	}
	if (node.value[node.value.length - 1]! & 0x80) throw new Asn1Error('An object identifier is cut short.');
	const head = arcs.shift()!;
	const first = head < 80n ? head / 40n : 2n;
	return [first, head - first * 40n, ...arcs].join('.');
}

/** An INTEGER's contents as unsigned big-endian bytes, without the sign byte. */
export function integerBytes(node: Asn1): Uint8Array {
	if (!is(node, TAG.INTEGER) || node.value.length === 0) throw new Asn1Error('Expected an integer.');
	let start = 0;
	while (start < node.value.length - 1 && node.value[start] === 0) start++;
	return node.value.subarray(start);
}

export function readInteger(node: Asn1): bigint {
	if (!is(node, TAG.INTEGER) || node.value.length === 0) throw new Asn1Error('Expected an integer.');
	let value = 0n;
	for (const b of node.value) value = (value << 8n) | BigInt(b);
	// Two's complement for negative numbers.
	if (node.value[0]! & 0x80) value -= 1n << BigInt(node.value.length * 8);
	return value;
}

/** Number of significant bits in unsigned big-endian bytes (e.g. an RSA modulus). */
export function bitLength(bytes: Uint8Array): number {
	let i = 0;
	while (i < bytes.length && bytes[i] === 0) i++;
	if (i === bytes.length) return 0;
	return (bytes.length - i - 1) * 8 + (32 - Math.clz32(bytes[i]!));
}

export function readBitString(node: Asn1): { unusedBits: number; bytes: Uint8Array } {
	if (!is(node, TAG.BIT_STRING) || node.value.length === 0) throw new Asn1Error('Expected a bit string.');
	const unusedBits = node.value[0]!;
	if (unusedBits > 7) throw new Asn1Error('A bit string is malformed.');
	return { unusedBits, bytes: node.value.subarray(1) };
}

export function readBoolean(node: Asn1): boolean {
	if (!is(node, TAG.BOOLEAN) || node.value.length !== 1) throw new Asn1Error('Expected a boolean.');
	return node.value[0] !== 0;
}

const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** Decode any of the ASN.1 string types to text. */
export function readString(node: Asn1): string {
	const { value } = node;
	switch (node.tag) {
		case TAG.UTF8_STRING:
			return new TextDecoder().decode(value);
		case TAG.BMP_STRING: {
			let out = '';
			for (let i = 0; i + 1 < value.length; i += 2)
				out += String.fromCharCode((value[i]! << 8) | value[i + 1]!);
			return out;
		}
		case TAG.UNIVERSAL_STRING: {
			let out = '';
			for (let i = 0; i + 3 < value.length; i += 4) {
				const cp = ((value[i]! << 24) | (value[i + 1]! << 16) | (value[i + 2]! << 8) | value[i + 3]!) >>> 0;
				out += cp <= 0x10ffff ? String.fromCodePoint(cp) : '�';
			}
			return out;
		}
		default:
			return value.length > 4096 ? latin1(value.subarray(0, 4096)) : latin1(value);
	}
}

/** UTCTime or GeneralizedTime as a Date. */
export function readTime(node: Asn1): Date {
	const text = latin1(node.value);
	let match: RegExpExecArray | null;
	let year: number;
	if (node.tag === TAG.UTC_TIME) {
		match = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})$/.exec(text);
		if (!match) throw new Asn1Error(`"${text}" is not a valid time.`);
		const yy = Number(match[1]);
		year = yy >= 50 ? 1900 + yy : 2000 + yy;
	} else if (node.tag === TAG.GENERALIZED_TIME) {
		match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?(Z|[+-]\d{4})?$/.exec(text);
		if (!match) throw new Asn1Error(`"${text}" is not a valid time.`);
		year = Number(match[1]);
	} else {
		throw new Asn1Error('Expected a time.');
	}
	const [, , month, day, hour, minute, second = '0', zone = 'Z'] = match;
	let ms = Date.UTC(year, Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
	if (zone !== 'Z') {
		const sign = zone.startsWith('-') ? -1 : 1;
		ms -= sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3))) * 60_000;
	}
	return new Date(ms);
}

// ---------------------------------------------------------------------------------------------
// Writing

function encodeLength(length: number): number[] {
	if (length < 0x80) return [length];
	const bytes: number[] = [];
	for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
	return [0x80 | bytes.length, ...bytes];
}

/** Encode one element. `tag` is the full identifier byte, e.g. 0x30 for SEQUENCE. */
export function encodeDer(tag: number, ...contents: Uint8Array[]): Uint8Array {
	const length = contents.reduce((sum, c) => sum + c.length, 0);
	const header = [tag, ...encodeLength(length)];
	const out = new Uint8Array(header.length + length);
	out.set(header);
	let at = header.length;
	for (const c of contents) {
		out.set(c, at);
		at += c.length;
	}
	return out;
}

export function encodeOid(oid: string): Uint8Array {
	const arcs = oid.split('.').map(BigInt);
	if (arcs.length < 2) throw new Asn1Error(`"${oid}" is not an object identifier.`);
	const values = [arcs[0]! * 40n + arcs[1]!, ...arcs.slice(2)];
	const bytes: number[] = [];
	for (const value of values) {
		const chunk: number[] = [Number(value & 0x7fn)];
		for (let v = value >> 7n; v > 0n; v >>= 7n) chunk.unshift(Number(v & 0x7fn) | 0x80);
		bytes.push(...chunk);
	}
	return encodeDer(0x06, Uint8Array.from(bytes));
}

// ---------------------------------------------------------------------------------------------
// PEM

export interface PemBlock {
	label: string;
	der: Uint8Array;
}

export function base64ToBytes(text: string): Uint8Array {
	const clean = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.replace(/=+$/, '').length % 4 === 1) {
		throw new Asn1Error('This is not valid base64.');
	}
	const binary = atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, '='));
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** All `-----BEGIN X-----` blocks in the text. Headers such as `Proc-Type:` are skipped. */
export function parsePem(text: string): PemBlock[] {
	const blocks: PemBlock[] = [];
	const pattern = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
	for (const match of text.matchAll(pattern)) {
		const body = match[2]!
			.split(/\r?\n/)
			.filter((line) => !line.includes(':'))
			.join('');
		blocks.push({ label: match[1]!, der: base64ToBytes(body) });
	}
	return blocks;
}

/** Colon-separated uppercase hex, e.g. "0A:1B:FF". */
export function toHex(bytes: Uint8Array, separator = ':'): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(separator);
}
