/**
 * Encrypting and decrypting files in the age format (age-encryption.org/v1) with typage, as
 * streams so files of any size pass through in 64 KiB chunks. Pure: no DOM (Node and browsers).
 */
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import { ARMOR_BEGIN, ArmorError, Dearmorer, armorStream, dearmorStream } from './armor';

export const AGE_MAGIC = 'age-encryption.org/v1\n';
/** age's default scrypt work factor (2^18): about a second per file. */
export const WORK_FACTOR = 18;

export type Format = 'age' | 'armored' | 'other';

const ascii = (text: string) => new TextEncoder().encode(text);
const startsWith = (bytes: Uint8Array, prefix: Uint8Array, at = 0) =>
	bytes.length - at >= prefix.length && prefix.every((b, i) => bytes[at + i] === b);
const isSpace = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);

/** Whether the first bytes of a file are an age file, an armoured age file or something else. */
export function detectFormat(head: Uint8Array): Format {
	if (startsWith(head, ascii('age-encryption.org/'))) return 'age';
	let i = 0;
	while (i < head.length && isSpace(head[i]!)) i++;
	return startsWith(head, ascii(ARMOR_BEGIN), i) ? 'armored' : 'other';
}

// ---------------------------------------------------------------------------------------------
// What a file's header says

export interface HeaderInfo {
	/** Protected with a passphrase (an scrypt stanza). */
	passphrase: boolean;
	/** X25519 and post-quantum hybrid keys it is encrypted to. */
	keys: number;
	/** Recipient types this tool can't decrypt, e.g. "ssh-ed25519" or a plugin's "piv-p256". */
	unsupported: string[];
}

const SUPPORTED = new Set(['X25519', 'mlkem768x25519', 'scrypt']);
/** Types written only to test that implementations skip unknown stanzas. */
const GREASE = /-grease$/;

/**
 * Read the recipient types from the start of an age file (binary or armoured). Returns undefined
 * when the header can't be read from `head` (not age, or cut off before the end of the header).
 */
export function headerInfo(head: Uint8Array): HeaderInfo | undefined {
	let bytes = head;
	if (detectFormat(head) === 'armored') {
		try {
			// Decode the complete lines we have; the rest of the file doesn't matter here.
			const end = head.lastIndexOf(0x0a);
			bytes = concat(new Dearmorer().push(head.subarray(0, end + 1)));
		} catch {
			return undefined;
		}
	}
	if (!startsWith(bytes, ascii(AGE_MAGIC))) return undefined;
	const text = new TextDecoder('latin1').decode(bytes);
	const lines = text.split('\n');
	const info: HeaderInfo = { passphrase: false, keys: 0, unsupported: [] };
	for (const line of lines.slice(1)) {
		if (line.startsWith('--- ')) return info;
		if (!line.startsWith('-> ')) continue;
		const type = line.slice(3).split(' ')[0] ?? '';
		if (type === 'scrypt') info.passphrase = true;
		else if (SUPPORTED.has(type)) info.keys++;
		else if (!GREASE.test(type) && !info.unsupported.includes(type)) info.unsupported.push(type);
	}
	return undefined;
}

/** What a file needs, in a few words, e.g. "Passphrase" or "2 keys". */
export function describeHeader(info: HeaderInfo): string {
	const parts: string[] = [];
	if (info.passphrase) parts.push('Protected with a passphrase');
	if (info.keys) parts.push(`Encrypted to ${info.keys === 1 ? 'a public key' : `${info.keys} public keys`}`);
	if (info.unsupported.length) {
		const ssh = info.unsupported.some((t) => t.startsWith('ssh-'));
		parts.push(
			ssh
				? 'Encrypted to an SSH key, which this tool can’t use (the age command-line tool can)'
				: `Also needs a key type this tool can’t use (${info.unsupported.join(', ')})`,
		);
	}
	return parts.join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Keys and passphrases

export interface KeyPair {
	/** The secret key, AGE-SECRET-KEY-1… */
	identity: string;
	/** The public key, age1… */
	recipient: string;
	created: Date;
}

export async function generateKeyPair(): Promise<KeyPair> {
	const identity = await generateX25519Identity();
	return { identity, recipient: await identityToRecipient(identity), created: new Date() };
}

/** A key file like age-keygen writes, which `age -d -i` reads. */
export function identityFile(pair: KeyPair): string {
	const created = pair.created.toISOString().replace(/\.\d+Z$/, 'Z');
	return `# created: ${created}\n# public key: ${pair.recipient}\n${pair.identity}\n`;
}

/** Lines of a recipients or identities list, without blank lines and # comments. */
function keyLines(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith('#'));
}

const short = (key: string) => (key.length > 24 ? `${key.slice(0, 16)}…${key.slice(-6)}` : key);

export interface ParsedKeys {
	keys: string[];
	/** One readable message per line that isn't usable. */
	problems: string[];
}

/** Public keys (age1…), one per line, as in a recipients file. */
export function parseRecipients(text: string): ParsedKeys {
	const keys: string[] = [];
	const problems: string[] = [];
	for (const line of keyLines(text)) {
		if (/^ssh-(ed25519|rsa)\s/.test(line)) {
			problems.push(`${short(line)}: SSH keys aren’t supported here. Use an age public key (age1…).`);
		} else if (/^AGE-SECRET-KEY-/i.test(line)) {
			problems.push('A secret key was pasted as a recipient. Paste its public key (age1…) instead.');
		} else if (!/^age1/.test(line) || /\s/.test(line)) {
			problems.push(`${short(line)}: not an age public key (they start with age1).`);
		} else {
			try {
				new Encrypter().addRecipient(line);
				if (!keys.includes(line)) keys.push(line);
			} catch {
				problems.push(`${short(line)}: this public key is mistyped (its checksum doesn’t match).`);
			}
		}
	}
	return { keys, problems };
}

/** Secret keys (AGE-SECRET-KEY-1…), one per line, as in a key file made by age-keygen. */
export function parseIdentities(text: string): ParsedKeys {
	const keys: string[] = [];
	const problems: string[] = [];
	for (const line of keyLines(text)) {
		if (/^age1/.test(line)) {
			problems.push('A public key (age1…) can’t decrypt: paste the secret key (AGE-SECRET-KEY-1…).');
		} else if (!/^AGE-SECRET-KEY-(PQ-)?1/.test(line)) {
			problems.push(`${short(line)}: not an age secret key (they start with AGE-SECRET-KEY-1).`);
		} else {
			try {
				new Decrypter().addIdentity(line);
				if (!keys.includes(line)) keys.push(line);
			} catch {
				problems.push(`${short(line)}: this secret key is mistyped (its checksum doesn’t match).`);
			}
		}
	}
	return { keys, problems };
}

/** Whether a small text file looks like a key file (for loading identities from a dropped file). */
export function looksLikeKeyFile(text: string): boolean {
	return /^AGE-SECRET-KEY-(PQ-)?1[0-9A-Z]+$/m.test(text);
}

export type RandomBytes = (length: number) => Uint8Array;
const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));
/** No look-alikes (0/o, 1/l), so it can be read out or typed. 32 symbols: 5 bits each. */
const PASSPHRASE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** A random passphrase of 6 groups of 4 characters: 120 bits, e.g. "k7wd-mq2x-…". */
export function generatePassphrase(random: RandomBytes = cryptoRandom): string {
	const bytes = random(24);
	const chars = Array.from(bytes, (b) => PASSPHRASE_ALPHABET[b & 31]);
	return Array.from({ length: 6 }, (_, i) => chars.slice(i * 4, i * 4 + 4).join('')).join('-');
}

/** A gentle warning for passphrases that are easy to guess, or undefined. */
export function passphraseWarning(passphrase: string): string | undefined {
	if (!passphrase) return undefined;
	if (passphrase.length < 10)
		return 'This passphrase is short. Anyone with the file can try guesses without limit: use at least 10 random characters or 5 random words.';
	if (/^(.)\1+$/.test(passphrase) || /^(password|passphrase|123456)/i.test(passphrase))
		return 'This passphrase is easy to guess.';
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// Encrypting and decrypting

export interface EncryptOptions {
	/** Encrypt with this passphrase… */
	passphrase?: string;
	/** …or to these public keys (age1…). */
	recipients?: string[];
	/** Write ASCII-armoured text instead of binary. */
	armor?: boolean;
	/** scrypt work factor (log2), for tests. */
	workFactor?: number;
}

export interface DecryptOptions {
	passphrases?: string[];
	identities?: string[];
}

export async function encryptStream(
	input: ReadableStream<Uint8Array>,
	options: EncryptOptions,
): Promise<ReadableStream<Uint8Array>> {
	const encrypter = new Encrypter();
	if (options.passphrase !== undefined) {
		if (!options.passphrase) throw new Error('Enter a passphrase.');
		encrypter.setPassphrase(options.passphrase);
		encrypter.setScryptWorkFactor(options.workFactor ?? WORK_FACTOR);
	} else {
		if (!options.recipients?.length) throw new Error('Add at least one public key to encrypt to.');
		for (const recipient of options.recipients) encrypter.addRecipient(recipient);
	}
	const encrypted: ReadableStream<Uint8Array> = await encrypter.encrypt(input);
	return options.armor ? encrypted.pipeThrough(armorStream()) : encrypted;
}

/** Read at least `size` bytes (or all of a shorter stream) and give back a stream that still has them. */
export async function peek(
	input: ReadableStream<Uint8Array>,
	size: number,
): Promise<{ head: Uint8Array; stream: ReadableStream<Uint8Array> }> {
	const reader = input.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	let done = false;
	while (length < size) {
		const next = await reader.read();
		if (next.done) {
			done = true;
			break;
		}
		chunks.push(next.value);
		length += next.value.length;
	}
	const head = concat(chunks);
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			if (head.length) controller.enqueue(head);
			if (done) controller.close();
		},
		async pull(controller) {
			const next = await reader.read();
			if (next.done) controller.close();
			else controller.enqueue(next.value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
	return { head, stream };
}

/**
 * Decrypt an age file (binary or armoured). Resolves once the header has been checked; errors in
 * the encrypted contents surface while the returned stream is read. Errors are `AgeError`s.
 */
export async function decryptStream(
	input: ReadableStream<Uint8Array>,
	options: DecryptOptions,
): Promise<ReadableStream<Uint8Array>> {
	const passphrases = options.passphrases?.filter(Boolean) ?? [];
	const identities = options.identities ?? [];
	if (!passphrases.length && !identities.length) throw new AgeError('no-key');
	const { head, stream } = await peek(input, 64);
	const format = detectFormat(head);
	if (format === 'other') throw new AgeError('not-age');
	const decrypter = new Decrypter();
	for (const passphrase of passphrases) decrypter.addPassphrase(passphrase);
	for (const identity of identities) decrypter.addIdentity(identity);
	try {
		const source = format === 'armored' ? stream.pipeThrough(dearmorStream()) : stream;
		return await decrypter.decrypt(source);
	} catch (err) {
		throw toAgeError(err);
	}
}

export type ErrorKind =
	| 'no-key'
	| 'not-age'
	| 'version'
	| 'armor'
	| 'header'
	| 'truncated'
	| 'work-factor'
	| 'no-match'
	| 'hmac'
	| 'payload';

export class AgeError extends Error {
	constructor(
		readonly kind: ErrorKind,
		readonly detail = '',
	) {
		super(detail ? `${kind}: ${detail}` : kind);
	}
}

/** Sort an error from typage, the armour or the stream into a kind the page can explain. */
export function toAgeError(err: unknown): AgeError {
	if (err instanceof AgeError) return err;
	const message = err instanceof Error ? err.message : String(err);
	if (err instanceof ArmorError) return new AgeError('armor', message);
	const kind: ErrorKind = message.includes('no identity matched')
		? 'no-match'
		: message.includes('invalid header HMAC')
			? 'hmac'
			: /invalid tag|final chunk is empty|tagLength/.test(message)
				? 'payload'
				: message.includes('stream ended before')
					? 'truncated'
					: message.includes('work factor is too high')
						? 'work-factor'
						: message.startsWith('invalid version')
							? 'version'
							: 'header';
	return new AgeError(kind, message);
}

/** A readable explanation of a failed decryption. */
export function explain(error: AgeError, keys: { passphrase: boolean; identities: number }): string {
	switch (error.kind) {
		case 'no-key':
			return 'Enter the passphrase or paste a secret key to decrypt with.';
		case 'not-age':
			return 'This isn’t an age-encrypted file.';
		case 'version':
			return 'This file was made by a newer version of age that this tool doesn’t support.';
		case 'armor':
			return `The text (ASCII-armoured) file is damaged: ${error.detail}.`;
		case 'header':
			return 'The file’s header is malformed, so it can’t be decrypted.';
		case 'truncated':
			return 'The file is cut short.';
		case 'work-factor':
			return 'This file’s passphrase protection is set stronger than this tool allows (scrypt work factor above 20).';
		case 'no-match':
			return keys.passphrase && keys.identities
				? 'Neither the passphrase nor the secret keys can decrypt this file.'
				: keys.passphrase
					? 'Wrong passphrase.'
					: keys.identities === 1
						? 'This secret key can’t decrypt this file: it was encrypted to someone else.'
						: 'None of these secret keys can decrypt this file.';
		case 'hmac':
			return 'The file’s header has been changed or damaged, so it can’t be trusted.';
		case 'payload':
			return 'The file is damaged or has been tampered with: its contents failed the integrity check, so nothing was decrypted.';
	}
}

// ---------------------------------------------------------------------------------------------
// Streams and names

/** Count bytes as they pass, e.g. for a progress bar. */
export function counter(onBytes: (total: number) => void): TransformStream<Uint8Array, Uint8Array> {
	let total = 0;
	return new TransformStream({
		transform(chunk, controller) {
			total += chunk.length;
			onBytes(total);
			controller.enqueue(chunk);
		},
	});
}

/** Gather a stream into a Blob in batches, so large outputs can live outside the JS heap. */
export async function collectBlob(
	stream: ReadableStream<Uint8Array>,
	type = 'application/octet-stream',
): Promise<Blob> {
	const BATCH = 16 * 1024 * 1024;
	const blobs: Blob[] = [];
	let chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	const reader = stream.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value as Uint8Array<ArrayBuffer>);
		size += value.length;
		if (size >= BATCH) {
			blobs.push(new Blob(chunks));
			chunks = [];
			size = 0;
		}
	}
	if (chunks.length) blobs.push(new Blob(chunks));
	return new Blob(blobs, { type });
}

export function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** "report.pdf" → "report.pdf.age" (age's convention, armoured or not). */
export function encryptedName(name: string): string {
	return `${name || 'file'}.age`;
}

/** "report.pdf.age" → "report.pdf"; other names get "-decrypted" before their extension. */
export function decryptedName(name: string): string {
	const stripped = name.replace(/\.age$/i, '');
	if (stripped !== name) return stripped || 'decrypted';
	const dot = name.lastIndexOf('.');
	return dot > 0 ? `${name.slice(0, dot)}-decrypted${name.slice(dot)}` : `${name || 'file'}-decrypted`;
}
