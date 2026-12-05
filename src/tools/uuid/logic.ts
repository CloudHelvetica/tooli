/** Returns `length` random bytes. Injectable so tests are deterministic. */
export type RandomBytes = (length: number) => Uint8Array;

export type IdType = 'uuid-v4' | 'uuid-v7' | 'ulid' | 'nanoid';

export interface GenerateOptions {
	type: IdType;
	/** How many ids to generate (1–100). */
	count?: number;
	/** Uppercase hex digits (UUIDs only). */
	uppercase?: boolean;
	/** Drop the hyphens (UUIDs only). */
	noHyphens?: boolean;
	/** Unix time in milliseconds used by UUID v7 and ULID. Defaults to now. */
	timestamp?: number;
	/** Source of randomness. Defaults to `crypto.getRandomValues`. */
	random?: RandomBytes;
}

const MAX_TIMESTAMP = 2 ** 48 - 1;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const NANOID_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

export const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

function take(random: RandomBytes, length: number): Uint8Array {
	const bytes = random(length);
	if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
		throw new Error(`Random source must return exactly ${length} bytes.`);
	}
	return Uint8Array.from(bytes);
}

function checkTimestamp(timestamp: number): void {
	if (!Number.isInteger(timestamp) || timestamp < 0 || timestamp > MAX_TIMESTAMP) {
		throw new Error('Timestamp must be a whole number of milliseconds between 0 and 2^48 − 1.');
	}
}

function formatUuid(bytes: Uint8Array): string {
	let hex = '';
	for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Random UUID (version 4, RFC 9562 §5.4). */
export function uuidV4(random: RandomBytes = cryptoRandom): string {
	const bytes = take(random, 16);
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	return formatUuid(bytes);
}

/**
 * Time-ordered UUID (version 7, RFC 9562 §5.7): 48-bit Unix ms timestamp, then random bits.
 * Pass a 12-bit `counter` to use `rand_a` as a monotonic counter (RFC 9562 §6.2, method 1).
 */
export function uuidV7(
	timestamp: number = Date.now(),
	random: RandomBytes = cryptoRandom,
	counter?: number,
): string {
	checkTimestamp(timestamp);
	if (counter !== undefined && (!Number.isInteger(counter) || counter < 0 || counter > 0xfff)) {
		throw new Error('UUID v7 counter must be an integer between 0 and 4095.');
	}
	const bytes = take(random, 16);
	for (let i = 0; i < 6; i++) bytes[i] = Math.floor(timestamp / 2 ** (8 * (5 - i))) % 256;
	if (counter !== undefined) {
		bytes[6] = counter >> 8;
		bytes[7] = counter & 0xff;
	}
	bytes[6] = (bytes[6]! & 0x0f) | 0x70;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	return formatUuid(bytes);
}

function encodeUlid(timestamp: number, randomness: bigint): string {
	let value = (BigInt(timestamp) << 80n) | randomness;
	let out = '';
	for (let i = 0; i < 26; i++) {
		out = CROCKFORD[Number(value & 31n)]! + out;
		value >>= 5n;
	}
	return out;
}

function randomBits80(random: RandomBytes): bigint {
	let value = 0n;
	for (const byte of take(random, 10)) value = (value << 8n) | BigInt(byte);
	return value;
}

/** ULID: 48-bit Unix ms timestamp + 80 random bits, as 26 Crockford Base32 characters. */
export function ulid(timestamp: number = Date.now(), random: RandomBytes = cryptoRandom): string {
	checkTimestamp(timestamp);
	return encodeUlid(timestamp, randomBits80(random));
}

/** Nano ID: 21 URL-safe characters (126 random bits). 64 symbols, so masking a byte has no bias. */
export function nanoId(random: RandomBytes = cryptoRandom, size = 21): string {
	let out = '';
	for (const byte of take(random, size)) out += NANOID_ALPHABET[byte & 63]!;
	return out;
}

/**
 * Generate a batch of ids. UUID v7 and ULID batches share one timestamp and are
 * strictly increasing (so they also sort in generation order).
 */
export function generateIds(options: GenerateOptions): string[] {
	const { type, count = 1, uppercase = false, noHyphens = false, random } = options;
	if (!Number.isInteger(count) || count < 1 || count > 100) {
		throw new Error('Count must be a whole number between 1 and 100.');
	}
	const rand = random ?? cryptoRandom;
	const timestamp = options.timestamp ?? Date.now();
	const formatUuidOption = (id: string) => {
		const cased = uppercase ? id.toUpperCase() : id;
		return noHyphens ? cased.replaceAll('-', '') : cased;
	};
	const indices = Array.from({ length: count }, (_, i) => i);

	switch (type) {
		case 'uuid-v4':
			// Prefer the platform generator unless a custom random source was injected.
			return indices.map(() => formatUuidOption(random ? uuidV4(random) : crypto.randomUUID()));
		case 'uuid-v7': {
			// Random 11-bit counter seed leaves room for 100 increments inside the 12-bit rand_a field.
			const seedBytes = take(rand, 2);
			const seed = ((seedBytes[0]! & 0x07) << 8) | seedBytes[1]!;
			return indices.map((i) => formatUuidOption(uuidV7(timestamp, rand, seed + i)));
		}
		case 'ulid': {
			checkTimestamp(timestamp);
			// Monotonic ULIDs: increment the random part; clearing its top bit rules out overflow.
			const first = randomBits80(rand) & ((1n << 79n) - 1n);
			return indices.map((i) => encodeUlid(timestamp, first + BigInt(i)));
		}
		case 'nanoid':
			return indices.map(() => nanoId(rand));
		default:
			throw new Error(`Unknown id type "${String(type)}".`);
	}
}
