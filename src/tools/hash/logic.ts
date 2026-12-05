import { blake2b } from '@noble/hashes/blake2.js';
import { blake3 } from '@noble/hashes/blake3.js';
import { hmac } from '@noble/hashes/hmac.js';
import { md5, sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import { sha3_256, sha3_512 } from '@noble/hashes/sha3.js';

export type Encoding = 'hex' | 'base64';

type Bytes = Uint8Array<ArrayBuffer>;

interface Algorithm {
	id: string;
	label: string;
	/** Whether the classic HMAC construction is offered for this algorithm. */
	hmac: boolean;
	digest: (data: Bytes) => Uint8Array;
	mac?: (key: Bytes, data: Bytes) => Uint8Array;
}

/** Every supported algorithm, in display order. BLAKE2b/BLAKE3 have their own keyed modes, so no HMAC. */
export const ALGORITHMS: readonly Algorithm[] = [
	{ id: 'md5', label: 'MD5', hmac: true, digest: (d) => md5(d), mac: (k, d) => hmac(md5, k, d) },
	{ id: 'sha1', label: 'SHA-1', hmac: true, digest: (d) => sha1(d), mac: (k, d) => hmac(sha1, k, d) },
	{ id: 'sha256', label: 'SHA-256', hmac: true, digest: (d) => sha256(d), mac: (k, d) => hmac(sha256, k, d) },
	{ id: 'sha384', label: 'SHA-384', hmac: true, digest: (d) => sha384(d), mac: (k, d) => hmac(sha384, k, d) },
	{ id: 'sha512', label: 'SHA-512', hmac: true, digest: (d) => sha512(d), mac: (k, d) => hmac(sha512, k, d) },
	{
		id: 'sha3-256',
		label: 'SHA3-256',
		hmac: true,
		digest: (d) => sha3_256(d),
		mac: (k, d) => hmac(sha3_256, k, d),
	},
	{
		id: 'sha3-512',
		label: 'SHA3-512',
		hmac: true,
		digest: (d) => sha3_512(d),
		mac: (k, d) => hmac(sha3_512, k, d),
	},
	{ id: 'blake2b', label: 'BLAKE2b', hmac: false, digest: (d) => blake2b(d) },
	{ id: 'blake3', label: 'BLAKE3', hmac: false, digest: (d) => blake3(d) },
];

export interface DigestRow {
	id: string;
	label: string;
	/** The encoded digest, or `null` when the algorithm is not available in HMAC mode. */
	value: string | null;
}

export function encodeBytes(bytes: Uint8Array, encoding: Encoding): string {
	if (encoding === 'hex') {
		let hex = '';
		for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
		return hex;
	}
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function toBytes(data: string | Uint8Array): Bytes {
	return typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
}

/**
 * Hash `data` (text is hashed as UTF-8) with every algorithm.
 * With a non-empty `hmacKey`, compute HMACs instead; unsupported algorithms get `value: null`.
 */
export function digestAll(
	data: string | Uint8Array,
	options: { encoding?: Encoding; hmacKey?: string | Uint8Array } = {},
): DigestRow[] {
	const encoding = options.encoding ?? 'hex';
	if (encoding !== 'hex' && encoding !== 'base64')
		throw new Error(`Unknown output encoding "${String(encoding)}".`);
	const bytes = toBytes(data);
	const key = options.hmacKey === undefined ? undefined : toBytes(options.hmacKey);
	const keyed = key !== undefined && key.length > 0;
	return ALGORITHMS.map((algorithm) => {
		let value: string | null;
		if (!keyed) value = encodeBytes(algorithm.digest(bytes), encoding);
		else value = algorithm.mac ? encodeBytes(algorithm.mac(key, bytes), encoding) : null;
		return { id: algorithm.id, label: algorithm.label, value };
	});
}
