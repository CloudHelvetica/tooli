/**
 * OpenSSH keys: the public key line ("ssh-ed25519 AAAA… comment"), the "openssh-key-v1" private
 * key file with optional passphrase protection (bcrypt_pbkdf + aes256-ctr, as ssh-keygen writes
 * it), SHA256 fingerprints and the randomart picture. Keys come from Web Crypto. No DOM.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bcryptPbkdf } from './bcrypt-pbkdf';

export type SshKeyType = 'ed25519' | 'rsa-2048' | 'rsa-3072' | 'rsa-4096';

export const SSH_KEY_TYPES: { value: SshKeyType; label: string }[] = [
	{ value: 'ed25519', label: 'Ed25519 (recommended)' },
	{ value: 'rsa-4096', label: 'RSA 4096-bit' },
	{ value: 'rsa-3072', label: 'RSA 3072-bit' },
	{ value: 'rsa-2048', label: 'RSA 2048-bit' },
];

export interface SshKey {
	algorithm: 'ssh-ed25519' | 'ssh-rsa';
	/** 256 for Ed25519, the modulus size for RSA. */
	bits: number;
	/** The public key in SSH wire format, as in a .pub line or authorized_keys. */
	publicBlob: Uint8Array;
	/** The private key fields that follow the key type in the private key file. */
	privateFields: Uint8Array;
	comment: string;
}

export class SshKeyError extends Error {}

// ---------------------------------------------------------------------------------------------
// SSH wire format (RFC 4251): uint32, string, mpint

const encoder = new TextEncoder();

class Writer {
	private readonly parts: Uint8Array[] = [];

	u32(value: number): this {
		const bytes = new Uint8Array(4);
		new DataView(bytes.buffer).setUint32(0, value);
		return this.raw(bytes);
	}

	/** A length-prefixed string of bytes or UTF-8 text. */
	string(value: Uint8Array | string): this {
		const bytes = typeof value === 'string' ? encoder.encode(value) : value;
		return this.u32(bytes.length).raw(bytes);
	}

	/** A non-negative integer from big-endian bytes: no leading zeros, plus a zero byte if the top bit is set. */
	mpint(value: Uint8Array): this {
		let start = 0;
		while (start < value.length && value[start] === 0) start++;
		const digits = value.subarray(start);
		if (digits.length && digits[0]! & 0x80) return this.string(concat([new Uint8Array(1), digits]));
		return this.string(digits);
	}

	raw(bytes: Uint8Array): this {
		this.parts.push(bytes);
		return this;
	}

	get length(): number {
		return this.parts.reduce((sum, part) => sum + part.length, 0);
	}

	finish(): Uint8Array {
		return concat(this.parts);
	}
}

class Reader {
	private at = 0;
	constructor(private readonly bytes: Uint8Array) {}

	u32(): number {
		if (this.at + 4 > this.bytes.length) throw new SshKeyError('The key is cut short.');
		const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.at, 4).getUint32(0);
		this.at += 4;
		return value;
	}

	string(): Uint8Array {
		const length = this.u32();
		if (this.at + length > this.bytes.length) throw new SshKeyError('The key is cut short.');
		const value = this.bytes.subarray(this.at, this.at + length);
		this.at += length;
		return value;
	}

	text(): string {
		return new TextDecoder().decode(this.string());
	}

	/** Everything not read yet. */
	rest(): Uint8Array {
		const value = this.bytes.subarray(this.at);
		this.at = this.bytes.length;
		return value;
	}
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function base64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function unbase64(text: string): Uint8Array {
	const clean = text.replace(/\s+/g, '');
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new SshKeyError('The key is not valid base64.');
	return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
}

const fromBase64Url = (text: string | undefined) => {
	if (!text) throw new SshKeyError('The browser returned an incomplete key.');
	return unbase64(
		text
			.replace(/-/g, '+')
			.replace(/_/g, '/')
			.padEnd(Math.ceil(text.length / 4) * 4, '='),
	);
};

// ---------------------------------------------------------------------------------------------
// Keys

/** Turn a Web Crypto private key, exported as JWK, into an SSH key. */
export function sshKeyFromJwk(jwk: JsonWebKey, comment: string): SshKey {
	if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
		const seed = fromBase64Url(jwk.d);
		const publicKey = fromBase64Url(jwk.x);
		if (seed.length !== 32 || publicKey.length !== 32)
			throw new SshKeyError('The Ed25519 key has the wrong size.');
		return {
			algorithm: 'ssh-ed25519',
			bits: 256,
			publicBlob: new Writer().string('ssh-ed25519').string(publicKey).finish(),
			// OpenSSH keeps the 32-byte seed followed by the public key as the "secret key".
			privateFields: new Writer()
				.string(publicKey)
				.string(concat([seed, publicKey]))
				.finish(),
			comment,
		};
	}
	if (jwk.kty === 'RSA') {
		const [n, e, d, p, q, qi] = [jwk.n, jwk.e, jwk.d, jwk.p, jwk.q, jwk.qi].map(fromBase64Url) as [
			Uint8Array,
			Uint8Array,
			Uint8Array,
			Uint8Array,
			Uint8Array,
			Uint8Array,
		];
		let bits = n.length * 8;
		for (let top = n[0]!; top < 0x80 && bits > 0; top <<= 1) bits--;
		return {
			algorithm: 'ssh-rsa',
			bits,
			publicBlob: new Writer().string('ssh-rsa').mpint(e).mpint(n).finish(),
			// n, e, d, iqmp (q⁻¹ mod p, which JWK calls qi), p, q.
			privateFields: new Writer().mpint(n).mpint(e).mpint(d).mpint(qi).mpint(p).mpint(q).finish(),
			comment,
		};
	}
	throw new SshKeyError('Only Ed25519 and RSA keys can be saved in OpenSSH format.');
}

/** A new key pair from the browser's Web Crypto. */
export async function generateSshKey(type: SshKeyType, comment: string): Promise<SshKey> {
	const algorithm =
		type === 'ed25519'
			? { name: 'Ed25519' }
			: {
					name: 'RSASSA-PKCS1-v1_5',
					modulusLength: Number(type.slice(4)),
					publicExponent: new Uint8Array([1, 0, 1]),
					hash: 'SHA-256',
				};
	let pair: CryptoKeyPair;
	try {
		pair = (await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])) as CryptoKeyPair;
	} catch {
		throw new SshKeyError(
			type === 'ed25519'
				? 'This browser cannot create Ed25519 keys. Update it, or choose RSA.'
				: 'This browser could not create the RSA key.',
		);
	}
	return sshKeyFromJwk(await crypto.subtle.exportKey('jwk', pair.privateKey), comment);
}

/** One line for a .pub file or authorized_keys: "ssh-ed25519 AAAA… comment". */
export function publicKeyLine(key: { algorithm: string; publicBlob: Uint8Array; comment: string }): string {
	const comment = key.comment.replace(/[\r\n]+/g, ' ').trim();
	return `${key.algorithm} ${base64(key.publicBlob)}${comment ? ` ${comment}` : ''}`;
}

/** Read the key type and blob from a public key line. */
export function parsePublicKeyLine(line: string): {
	algorithm: string;
	publicBlob: Uint8Array;
	comment: string;
} {
	const match = /^\s*(\S+)\s+([A-Za-z0-9+/]+={0,2})(?:\s+(.*?))?\s*$/.exec(line);
	if (!match) throw new SshKeyError('This is not an SSH public key line.');
	const publicBlob = unbase64(match[2]!);
	const algorithm = new Reader(publicBlob).text();
	if (algorithm !== match[1]) throw new SshKeyError('The key type does not match the key.');
	return { algorithm, publicBlob, comment: match[3] ?? '' };
}

/** "SHA256:…", the fingerprint ssh-keygen -l and SSH clients show. */
export function fingerprint(publicBlob: Uint8Array): string {
	return `SHA256:${base64(sha256(publicBlob)).replace(/=+$/, '')}`;
}

/**
 * The "randomart" picture ssh-keygen prints for a key (the "drunken bishop" walk over its SHA256
 * fingerprint), as in OpenSSH's sshkey.c.
 */
export function randomart(key: Pick<SshKey, 'algorithm' | 'bits' | 'publicBlob'>): string {
	const width = 17;
	const height = 9;
	const symbols = ' .o+=*BOX@%&#/^SE';
	const top = symbols.length - 1;
	const field = Array.from({ length: width }, () => new Array<number>(height).fill(0));
	let x = width >> 1;
	let y = height >> 1;
	for (let byte of sha256(key.publicBlob)) {
		for (let step = 0; step < 4; step++) {
			x = Math.min(Math.max(x + (byte & 1 ? 1 : -1), 0), width - 1);
			y = Math.min(Math.max(y + (byte & 2 ? 1 : -1), 0), height - 1);
			if (field[x]![y]! < top - 2) field[x]![y]!++;
			byte >>= 2;
		}
	}
	field[width >> 1]![height >> 1] = top - 1;
	field[x]![y] = top;
	const border = (label: string) => {
		const left = (width - label.length) >> 1;
		return `+${'-'.repeat(left)}${label}${'-'.repeat(width - left - label.length)}+`;
	};
	const kind = key.algorithm === 'ssh-ed25519' ? 'ED25519' : 'RSA';
	const rows = Array.from({ length: height }, (_, row) => {
		let line = '|';
		for (let column = 0; column < width; column++) line += symbols[Math.min(field[column]![row]!, top)];
		return `${line}|`;
	});
	return [border(`[${kind} ${key.bits}]`), ...rows, border('[SHA256]')].join('\n');
}

// ---------------------------------------------------------------------------------------------
// The private key file ("openssh-key-v1", PROTOCOL.key in the OpenSSH sources)

const MAGIC = encoder.encode('openssh-key-v1\0');
const BEGIN = '-----BEGIN OPENSSH PRIVATE KEY-----';
const END = '-----END OPENSSH PRIVATE KEY-----';

/** ssh-keygen's default number of bcrypt_pbkdf rounds (its -a option). */
export const DEFAULT_ROUNDS = 16;

export interface ProtectOptions {
	/** Encrypt with this passphrase (aes256-ctr, key from bcrypt_pbkdf). Empty or missing: no encryption. */
	passphrase?: string;
	rounds?: number;
	/** Fixed values, for tests; random by default. */
	salt?: Uint8Array;
	checkint?: number;
	onProgress?: (done: number) => void | Promise<void>;
}

async function aesCtr(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const cryptoKey = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-CTR', false, ['encrypt']);
	const out = await crypto.subtle.encrypt(
		{ name: 'AES-CTR', counter: iv as BufferSource, length: 128 },
		cryptoKey,
		data as BufferSource,
	);
	return new Uint8Array(out);
}

/** The private key file as ssh-keygen writes it: "-----BEGIN OPENSSH PRIVATE KEY-----"… */
export async function privateKeyFile(key: SshKey, options: ProtectOptions = {}): Promise<string> {
	const passphrase = options.passphrase ?? '';
	const encrypted = passphrase !== '';
	const rounds = options.rounds ?? DEFAULT_ROUNDS;
	const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
	const checkint = options.checkint ?? crypto.getRandomValues(new Uint32Array(1))[0]!;

	const secret = new Writer()
		.u32(checkint)
		.u32(checkint)
		.string(key.algorithm)
		.raw(key.privateFields)
		.string(key.comment);
	const blockSize = encrypted ? 16 : 8;
	const padding: number[] = [];
	for (let i = 1; (secret.length + padding.length) % blockSize !== 0; i++) padding.push(i & 0xff);
	let section = concat([secret.finish(), Uint8Array.from(padding)]);

	if (encrypted) {
		const derived = await bcryptPbkdf(encoder.encode(passphrase), salt, rounds, 48, {
			onProgress: options.onProgress,
		});
		section = await aesCtr(derived.subarray(0, 32), derived.subarray(32), section);
	}
	const body = new Writer()
		.raw(MAGIC)
		.string(encrypted ? 'aes256-ctr' : 'none')
		.string(encrypted ? 'bcrypt' : 'none')
		.string(encrypted ? new Writer().string(salt).u32(rounds).finish() : new Uint8Array())
		.u32(1)
		.string(key.publicBlob)
		.string(section)
		.finish();
	const lines = base64(body).match(/.{1,70}/g) ?? [];
	return `${BEGIN}\n${lines.join('\n')}\n${END}\n`;
}

export interface ParsedPrivateKey {
	key: SshKey;
	cipher: string;
	kdf: string;
	rounds?: number;
	salt?: Uint8Array;
	checkint: number;
}

/** Read (and with the passphrase, decrypt) an OpenSSH private key file. */
export async function readPrivateKeyFile(text: string, passphrase = ''): Promise<ParsedPrivateKey> {
	const start = text.indexOf(BEGIN);
	const end = text.indexOf(END);
	if (start < 0 || end < start) throw new SshKeyError('This is not an OpenSSH private key.');
	const bytes = unbase64(text.slice(start + BEGIN.length, end));
	if (!MAGIC.every((b, i) => bytes[i] === b)) throw new SshKeyError('This is not an OpenSSH private key.');
	const file = new Reader(bytes.subarray(MAGIC.length));
	const cipher = new TextDecoder().decode(file.string());
	const kdf = new TextDecoder().decode(file.string());
	const kdfOptions = new Reader(file.string());
	if (file.u32() !== 1) throw new SshKeyError('Files with several keys are not supported.');
	const publicBlob = file.string();
	let section = file.string();
	let rounds: number | undefined;
	let salt: Uint8Array | undefined;
	if (cipher !== 'none' || kdf !== 'none') {
		if (cipher !== 'aes256-ctr' || kdf !== 'bcrypt') {
			throw new SshKeyError(`Keys encrypted with ${cipher} are not supported.`);
		}
		if (!passphrase) throw new SshKeyError('This key is protected by a passphrase.');
		salt = kdfOptions.string();
		rounds = kdfOptions.u32();
		const derived = await bcryptPbkdf(encoder.encode(passphrase), salt, rounds, 48);
		section = await aesCtr(derived.subarray(0, 32), derived.subarray(32), section);
	}
	const secret = new Reader(section);
	const checkint = secret.u32();
	if (secret.u32() !== checkint) throw new SshKeyError('Wrong passphrase.');
	const algorithm = secret.text();
	if (algorithm !== 'ssh-ed25519' && algorithm !== 'ssh-rsa') {
		throw new SshKeyError(`${algorithm} keys are not supported.`);
	}
	const fields = new Writer();
	for (let i = algorithm === 'ssh-ed25519' ? 2 : 6; i > 0; i--) fields.string(secret.string());
	const comment = secret.text();
	const padding = secret.rest();
	if (!padding.every((b, i) => b === i + 1)) throw new SshKeyError('The private key is damaged.');
	let bits = 256;
	if (algorithm === 'ssh-rsa') {
		const pub = new Reader(publicBlob);
		pub.string();
		pub.string();
		const n = pub.string();
		bits = n.length * 8;
		for (let i = 0; i < n.length && n[i] === 0; i++) bits -= 8;
		const first = n.find((b) => b !== 0) ?? 0;
		bits -= Math.clz32(first) - 24;
	}
	return {
		key: { algorithm, bits, publicBlob, privateFields: fields.finish(), comment },
		cipher,
		kdf,
		rounds,
		salt,
		checkint,
	};
}

/** File names ssh-keygen would use. */
export function sshFileNames(key: Pick<SshKey, 'algorithm'>): { privateName: string; publicName: string } {
	const base = key.algorithm === 'ssh-ed25519' ? 'id_ed25519' : 'id_rsa';
	return { privateName: base, publicName: `${base}.pub` };
}
