/**
 * Shamir's secret sharing with a share format people can print, scan and type.
 *
 * A share looks like `TSS1-3-9f2c41d0-2-<base64url>`: format version, how many shares rebuild the
 * secret, an ID shared by every share of one split (so shares from different splits aren't
 * mixed), the share's number, and the share itself from Privy's audited library (its last byte
 * is the share's random x-coordinate). Before splitting, the secret gets a 4-byte
 * SHA-256 checksum appended, so a wrong or mistyped share is caught instead of yielding garbage.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { combine, split } from 'shamir-secret-sharing';

export const PREFIX = 'TSS1';
export const MAX_SECRET_BYTES = 2048;
export const MAX_SHARES = 50;
const CHECK = 4;

export interface Share {
	/** The text to print or store. */
	text: string;
	/** 1-based number, for people to tell shares apart. */
	number: number;
	threshold: number;
	setId: string;
	bytes: Uint8Array;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
	const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function checksum(secret: Uint8Array): Uint8Array {
	return sha256(secret).subarray(0, CHECK);
}

/** Split `secret` into `count` shares, any `threshold` of which rebuild it. */
export async function splitSecret(
	secret: string,
	count: number,
	threshold: number,
	random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b),
): Promise<Share[]> {
	const bytes = new TextEncoder().encode(secret);
	if (!secret) throw new Error('Enter the secret to split.');
	if (bytes.length > MAX_SECRET_BYTES) {
		throw new Error(
			`That secret is ${bytes.length} bytes; the most is ${MAX_SECRET_BYTES}, so each share still fits a QR code. To protect a file, encrypt it and split its password instead.`,
		);
	}
	if (!Number.isInteger(count) || count < 2 || count > MAX_SHARES) {
		throw new Error(`Make between 2 and ${MAX_SHARES} shares.`);
	}
	if (!Number.isInteger(threshold) || threshold < 2)
		throw new Error('At least 2 shares must be needed to rebuild it.');
	if (threshold > count) throw new Error(`You can’t need ${threshold} shares when there are only ${count}.`);
	const payload = new Uint8Array(bytes.length + CHECK);
	payload.set(bytes);
	payload.set(checksum(bytes), bytes.length);
	const setId = toHex(random(new Uint8Array(4)));
	const shares = await split(payload, count, threshold);
	return shares.map((share, i) => ({
		text: `${PREFIX}-${threshold}-${setId}-${i + 1}-${toBase64Url(share)}`,
		number: i + 1,
		threshold,
		setId,
		bytes: share,
	}));
}

const SHARE = /TSS1-(\d{1,3})-([0-9a-f]{8})-(\d{1,3})-([A-Za-z0-9_-]+)/g;

/** Every share found in `text` (pasted, scanned or typed, with anything around them). */
export function findShares(text: string): Share[] {
	const found: Share[] = [];
	for (const m of text.matchAll(SHARE)) {
		const threshold = Number(m[1]);
		let bytes: Uint8Array;
		try {
			bytes = fromBase64Url(m[4]!);
		} catch {
			continue;
		}
		if (threshold < 2 || threshold > 255 || bytes.length < CHECK + 2) continue;
		found.push({ text: m[0], number: Number(m[3]), threshold, setId: m[2]!, bytes });
	}
	return found;
}

export interface Progress {
	/** Distinct shares of the first set found. */
	shares: Share[];
	threshold: number;
	setId: string;
	/** Shares from another split, ignored. */
	otherSets: number;
	duplicates: number;
}

/** Group pasted shares: the first split's shares, without duplicates. */
export function collect(shares: Share[]): Progress | null {
	if (!shares.length) return null;
	const first = shares[0]!;
	// Keyed by x-coordinate (the last byte): two copies of one share can't rebuild anything.
	const seen = new Map<number, Share>();
	let otherSets = 0;
	let duplicates = 0;
	for (const s of shares) {
		const x = s.bytes[s.bytes.length - 1]!;
		if (s.setId !== first.setId || s.threshold !== first.threshold) otherSets++;
		else if (seen.has(x)) duplicates++;
		else seen.set(x, s);
	}
	return {
		shares: [...seen.values()].sort((a, b) => a.number - b.number),
		threshold: first.threshold,
		setId: first.setId,
		otherSets,
		duplicates,
	};
}

/** Rebuild the secret from enough shares of one split. */
export async function combineShares(shares: Share[]): Promise<string> {
	const progress = collect(shares);
	if (!progress) throw new Error('Paste or scan the shares.');
	const { threshold } = progress;
	if (progress.shares.length < threshold) {
		const more = threshold - progress.shares.length;
		throw new Error(
			`${more} more share${more === 1 ? '' : 's'} needed: any ${threshold} rebuild the secret.`,
		);
	}
	const use = progress.shares.slice(0, threshold).map((s) => s.bytes);
	const length = use[0]!.length;
	if (use.some((b) => b.length !== length))
		throw new Error('These shares are different lengths: one is mistyped or cut short.');
	let payload: Uint8Array;
	try {
		payload = await combine(use);
	} catch {
		throw new Error('These shares don’t fit together: one is mistyped or from another split.');
	}
	const secret = payload.subarray(0, payload.length - CHECK);
	const check = payload.subarray(payload.length - CHECK);
	if (toHex(check) !== toHex(checksum(secret))) {
		throw new Error('These shares don’t fit together: one is mistyped or from another split.');
	}
	return new TextDecoder('utf-8', { fatal: false }).decode(secret);
}
