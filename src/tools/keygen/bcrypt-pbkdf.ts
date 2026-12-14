/**
 * bcrypt_pbkdf, the key derivation OpenSSH uses for passphrase-protected private keys (the "bcrypt"
 * KDF in the "openssh-key-v1" format), with the Blowfish cipher it is built on. Ported from
 * OpenBSD's bcrypt_pbkdf.c and blowfish.c. Pure: no DOM.
 */
import { sha512 } from '@noble/hashes/sha2.js';

const WORDS = 18 + 4 * 256;

let initial: Uint32Array | undefined;

/**
 * Blowfish's initial state (P-array then the four S-boxes) is the fractional part of pi in
 * hexadecimal. Rather than ship 1042 constants, work them out once with Machin's formula,
 * pi = 16·atan(1/5) − 4·atan(1/239), in fixed point with 64 guard bits (about 40 ms).
 */
function initialState(): Uint32Array {
	if (initial) return initial;
	const bits = BigInt(WORDS * 32 + 64);
	const one = 1n << bits;
	const atanInverse = (x: bigint) => {
		const square = x * x;
		let power = one / x;
		let sum = power;
		for (let n = 1n; power !== 0n; n++) {
			power /= square;
			const term = power / (2n * n + 1n);
			sum += n & 1n ? -term : term;
		}
		return sum;
	};
	const fraction = 16n * atanInverse(5n) - 4n * atanInverse(239n) - (3n << bits);
	initial = new Uint32Array(WORDS);
	for (let i = 0; i < WORDS; i++) {
		initial[i] = Number((fraction >> (bits - BigInt(32 * (i + 1)))) & 0xffffffffn);
	}
	return initial;
}

/** A Blowfish key schedule: P-array in words 0–17, S-boxes in 18–1041. */
export class Blowfish {
	readonly state: Uint32Array;

	/** A fresh state; with `key`, the standard Blowfish key schedule for that key. */
	constructor(key?: Uint8Array) {
		this.state = initialState().slice();
		if (key) this.expand(key);
	}

	/** Encrypt one 64-bit block held as two words; returns [left, right]. */
	encrypt(left: number, right: number): [number, number] {
		const s = this.state;
		let l = left ^ s[0]!;
		let r = right;
		for (let i = 1; i <= 16; i += 2) {
			r ^=
				(((s[18 + (l >>> 24)]! + s[274 + ((l >>> 16) & 0xff)]!) ^ s[530 + ((l >>> 8) & 0xff)]!) +
					s[786 + (l & 0xff)]!) ^
				s[i]!;
			l ^=
				(((s[18 + (r >>> 24)]! + s[274 + ((r >>> 16) & 0xff)]!) ^ s[530 + ((r >>> 8) & 0xff)]!) +
					s[786 + (r & 0xff)]!) ^
				s[i + 1]!;
		}
		return [(r ^ s[17]!) >>> 0, l >>> 0];
	}

	/**
	 * Blowfish_expandstate (with `data`) or Blowfish_expand0state (without): mix `key` into the
	 * P-array, then refill the whole state by encrypting, xoring in `data` as it goes.
	 */
	expand(key: Uint8Array, data?: Uint8Array): void {
		const s = this.state;
		const keyWords = new Stream(key);
		for (let i = 0; i < 18; i++) s[i] = (s[i]! ^ keyWords.next()) >>> 0;
		const dataWords = data && new Stream(data);
		let l = 0;
		let r = 0;
		for (let i = 0; i < WORDS; i += 2) {
			if (dataWords) {
				l ^= dataWords.next();
				r ^= dataWords.next();
			}
			[l, r] = this.encrypt(l, r);
			s[i] = l;
			s[i + 1] = r;
		}
	}
}

/** Big-endian words read cyclically from bytes (Blowfish_stream2word). */
class Stream {
	private at = 0;
	constructor(private readonly bytes: Uint8Array) {}
	next(): number {
		let word = 0;
		for (let i = 0; i < 4; i++) {
			if (this.at >= this.bytes.length) this.at = 0;
			word = ((word << 8) | this.bytes[this.at++]!) >>> 0;
		}
		return word;
	}
}

const MAGIC = new TextEncoder().encode('OxychromaticBlowfishSwatDynamite');

/** One bcrypt_hash: 32 bytes from the SHA-512 hashes of the passphrase and salt. */
export function bcryptHash(sha2pass: Uint8Array, sha2salt: Uint8Array): Uint8Array {
	const cipher = new Blowfish();
	cipher.expand(sha2pass, sha2salt);
	for (let i = 0; i < 64; i++) {
		cipher.expand(sha2salt);
		cipher.expand(sha2pass);
	}
	const words = new Stream(MAGIC);
	const data = Array.from({ length: 8 }, () => words.next());
	for (let i = 0; i < 64; i++) {
		for (let j = 0; j < 8; j += 2) [data[j], data[j + 1]] = cipher.encrypt(data[j]!, data[j + 1]!);
	}
	const out = new Uint8Array(32);
	const view = new DataView(out.buffer);
	data.forEach((word, i) => view.setUint32(4 * i, word, true));
	return out;
}

export interface PbkdfOptions {
	/** Called between the bcrypt_hash steps with the share done (0–1); may pause to keep a page responsive. */
	onProgress?: (done: number) => void | Promise<void>;
}

/** bcrypt_pbkdf(pass, salt, rounds) → `length` bytes, as in OpenSSH. */
export async function bcryptPbkdf(
	pass: Uint8Array,
	salt: Uint8Array,
	rounds: number,
	length: number,
	{ onProgress }: PbkdfOptions = {},
): Promise<Uint8Array> {
	if (!Number.isInteger(rounds) || rounds < 1)
		throw new RangeError('The rounds must be a whole number of at least 1.');
	if (pass.length === 0 || salt.length === 0 || length < 1 || length > 1024 || salt.length > 1 << 20) {
		throw new RangeError('bcrypt_pbkdf needs a passphrase, a salt and 1–1024 output bytes.');
	}
	const stride = Math.ceil(length / 32);
	const amount = Math.ceil(length / stride);
	const key = new Uint8Array(length);
	const sha2pass = sha512(pass);
	const countSalt = new Uint8Array(salt.length + 4);
	countSalt.set(salt);
	const steps = stride * rounds;
	let step = 0;
	for (let count = 1; count <= stride; count++) {
		new DataView(countSalt.buffer).setUint32(salt.length, count);
		let hash = bcryptHash(sha2pass, sha512(countSalt));
		const out = hash.slice();
		await onProgress?.(++step / steps);
		for (let i = 1; i < rounds; i++) {
			hash = bcryptHash(sha2pass, sha512(hash));
			for (let j = 0; j < 32; j++) out[j]! ^= hash[j]!;
			await onProgress?.(++step / steps);
		}
		for (let i = 0; i < amount; i++) {
			const dest = i * stride + count - 1;
			if (dest >= length) break;
			key[dest] = out[i]!;
		}
	}
	return key;
}
