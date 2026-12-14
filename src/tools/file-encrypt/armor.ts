/**
 * age's ASCII armour as streams, so text-armoured files of any size can be written and read
 * without holding them in memory. The format is the strict PEM subset from the age spec:
 * a BEGIN line, base64 lines of exactly 64 characters with a shorter (padded) last line, and an
 * END line; whitespace is allowed only before and after, and lines may end in LF or CRLF.
 * Pure: works in Node and browsers.
 */

export const ARMOR_BEGIN = '-----BEGIN AGE ENCRYPTED FILE-----';
export const ARMOR_END = '-----END AGE ENCRYPTED FILE-----';

/** The armour is malformed (as opposed to the encrypted file inside it). */
export class ArmorError extends Error {}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const ENCODE = Uint8Array.from(ALPHABET, (c) => c.charCodeAt(0));
const DECODE = new Uint8Array(256).fill(255);
for (let i = 0; i < ALPHABET.length; i++) DECODE[ALPHABET.charCodeAt(i)] = i;
const PAD = 0x3d; // '='
const LF = 0x0a;
const CR = 0x0d;
const LINE_BYTES = 48;
const LINE_CHARS = 64;
/** Encode this many bytes at a time (a whole number of lines). */
const BATCH = LINE_BYTES * 1366;

const ascii = (text: string) => new TextEncoder().encode(text);
const isSpace = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);

/** Base64 lines of 64 characters (the last one shorter and padded), each followed by LF. */
function encodeLines(bytes: Uint8Array): Uint8Array {
	const lines = Math.ceil(bytes.length / LINE_BYTES);
	const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4 + lines);
	let o = 0;
	for (let line = 0; line < lines; line++) {
		const end = Math.min(bytes.length, (line + 1) * LINE_BYTES);
		let i = line * LINE_BYTES;
		for (; i + 3 <= end; i += 3) {
			const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
			out[o++] = ENCODE[n >> 18]!;
			out[o++] = ENCODE[(n >> 12) & 63]!;
			out[o++] = ENCODE[(n >> 6) & 63]!;
			out[o++] = ENCODE[n & 63]!;
		}
		if (i < end) {
			const two = i + 1 < end;
			const n = (bytes[i]! << 16) | (two ? bytes[i + 1]! << 8 : 0);
			out[o++] = ENCODE[n >> 18]!;
			out[o++] = ENCODE[(n >> 12) & 63]!;
			out[o++] = two ? ENCODE[(n >> 6) & 63]! : PAD;
			out[o++] = PAD;
		}
		out[o++] = LF;
	}
	return out;
}

/** Armour a whole file (for small inputs and tests). */
export function armor(bytes: Uint8Array): string {
	return `${ARMOR_BEGIN}\n${new TextDecoder().decode(encodeLines(bytes))}${ARMOR_END}\n`;
}

/** A stream that armours the bytes passing through it. */
export function armorStream(): TransformStream<Uint8Array, Uint8Array> {
	let pending = new Uint8Array(0);
	return new TransformStream({
		start(controller) {
			controller.enqueue(ascii(`${ARMOR_BEGIN}\n`));
		},
		transform(chunk, controller) {
			let data = chunk;
			if (pending.length) {
				data = new Uint8Array(pending.length + chunk.length);
				data.set(pending);
				data.set(chunk, pending.length);
			}
			const whole = data.length - (data.length % BATCH);
			if (whole) controller.enqueue(encodeLines(data.subarray(0, whole)));
			pending = data.slice(whole);
		},
		flush(controller) {
			if (pending.length) controller.enqueue(encodeLines(pending));
			controller.enqueue(ascii(`${ARMOR_END}\n`));
		},
	});
}

/** Decode one body line. `last`: the final line, which may be shorter and padded. */
function decodeLine(line: Uint8Array, last: boolean): Uint8Array {
	const length = line.length;
	if (last ? length === 0 || length > LINE_CHARS || length % 4 !== 0 : length !== LINE_CHARS) {
		throw new ArmorError('a line of the armour has the wrong length');
	}
	const pad = line[length - 1] !== PAD ? 0 : line[length - 2] !== PAD ? 1 : 2;
	if (pad && !last) throw new ArmorError('there is padding in the middle of the armour');
	const out = new Uint8Array((length / 4) * 3 - pad);
	let o = 0;
	for (let i = 0; i < length; i += 4) {
		const final = i + 4 === length;
		const a = DECODE[line[i]!]!;
		const b = DECODE[line[i + 1]!]!;
		const c = final && pad === 2 ? 0 : DECODE[line[i + 2]!]!;
		const d = final && pad >= 1 ? 0 : DECODE[line[i + 3]!]!;
		if ((a | b | c | d) > 63) throw new ArmorError('the armour contains characters that are not base64');
		const n = (a << 18) | (b << 12) | (c << 6) | d;
		out[o++] = n >> 16;
		if (final && pad === 2) {
			// The bits that padding drops must be zero (canonical base64).
			if (n & 0xffff) throw new ArmorError('the armour is not canonical base64');
			continue;
		}
		out[o++] = (n >> 8) & 0xff;
		if (final && pad === 1) {
			if (n & 0xff) throw new ArmorError('the armour is not canonical base64');
			continue;
		}
		out[o++] = n & 0xff;
	}
	return out;
}

const BEGIN = ascii(ARMOR_BEGIN);
const END = ascii(ARMOR_END);
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && b.every((x, i) => x === a[i]);

/**
 * Removes the armour from bytes fed to it in pieces, checking it as strictly as the age spec asks.
 * Throws `ArmorError` for malformed armour. Synchronous: wrapped by `dearmorStream` and `dearmor`.
 */
export class Dearmorer {
	private state: 'leading' | 'begin' | 'body' | 'trailing' = 'leading';
	private line: number[] = [];
	/** The latest body line: decoded once the next line shows whether it was the last. */
	private held: Uint8Array | undefined;

	/** Feed bytes; returns the decoded bytes that are certain so far. */
	push(chunk: Uint8Array): Uint8Array[] {
		const out: Uint8Array[] = [];
		let i = 0;
		while (i < chunk.length) {
			const b = chunk[i]!;
			if (this.state === 'leading') {
				i++;
				if (isSpace(b)) continue;
				this.state = 'begin';
				this.line.push(b);
			} else if (this.state === 'trailing') {
				i++;
				if (!isSpace(b)) throw new ArmorError('there is data after the END line');
			} else {
				const newline = chunk.indexOf(LF, i);
				const stop = newline < 0 ? chunk.length : newline;
				if (this.line.length + (stop - i) > LINE_CHARS + 2) {
					throw new ArmorError('a line of the armour is too long');
				}
				if (newline < 0) {
					for (let j = i; j < stop; j++) this.line.push(chunk[j]!);
					break;
				}
				// Most lines lie within one chunk: use them in place.
				let line: Uint8Array;
				if (this.line.length) {
					for (let j = i; j < stop; j++) this.line.push(chunk[j]!);
					line = Uint8Array.from(this.line);
					this.line = [];
				} else {
					line = chunk.subarray(i, stop);
				}
				i = newline + 1;
				if (line[line.length - 1] === CR) line = line.subarray(0, -1);
				this.endLine(line, out);
			}
		}
		return out;
	}

	/** The input is complete: returns the last decoded bytes, or throws if the armour is unfinished. */
	finish(): Uint8Array[] {
		const out: Uint8Array[] = [];
		if (this.line.length && this.state !== 'trailing') {
			this.endLine(Uint8Array.from(this.line), out);
			this.line = [];
		}
		if (this.state === 'leading' || this.state === 'begin') throw new ArmorError('it is empty');
		if (this.state !== 'trailing') throw new ArmorError('the END AGE ENCRYPTED FILE line is missing');
		return out;
	}

	private endLine(line: Uint8Array, out: Uint8Array[]): void {
		if (this.state === 'begin') {
			if (!same(line, BEGIN)) throw new ArmorError('it does not start with a BEGIN AGE ENCRYPTED FILE line');
			this.state = 'body';
			return;
		}
		// Whitespace after the END line is allowed, so trailing whitespace on it is too.
		let end = line.length;
		while (end && isSpace(line[end - 1]!)) end--;
		if (same(line.subarray(0, end), END)) {
			if (this.held) out.push(decodeLine(this.held, true));
			this.held = undefined;
			this.state = 'trailing';
			return;
		}
		if (this.held) out.push(decodeLine(this.held, false));
		// Keep a copy: the chunk it may point into is reused by some streams.
		this.held = line.slice();
	}
}

/** A stream that removes the armour (see `Dearmorer`). */
export function dearmorStream(): TransformStream<Uint8Array, Uint8Array> {
	const dearmorer = new Dearmorer();
	return new TransformStream({
		transform(chunk, controller) {
			for (const part of dearmorer.push(chunk)) controller.enqueue(part);
		},
		flush(controller) {
			for (const part of dearmorer.finish()) controller.enqueue(part);
		},
	});
}

/** Decode a whole armoured file (for small inputs). */
export function dearmor(text: string): Uint8Array {
	const dearmorer = new Dearmorer();
	const parts = [...dearmorer.push(ascii(text)), ...dearmorer.finish()];
	const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
