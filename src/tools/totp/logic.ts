/**
 * One-time passwords: HOTP (RFC 4226) and TOTP (RFC 6238) from a Base32 secret, otpauth:// links
 * (Google's Key URI format), Google Authenticator export links and QR codes. Pure: no DOM.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import jsQR from 'jsqr';
import { encode as encodeQr } from 'uqr';

export type Algorithm = 'SHA1' | 'SHA256' | 'SHA512';
export type OtpType = 'totp' | 'hotp';

export const ALGORITHMS: Algorithm[] = ['SHA1', 'SHA256', 'SHA512'];
export const DIGITS = [6, 7, 8];
export const PERIODS = [30, 60];

export interface OtpAccount {
	type: OtpType;
	secret: Uint8Array;
	algorithm: Algorithm;
	digits: number;
	/** TOTP: seconds each code lasts. */
	period: number;
	/** HOTP: the next counter value. */
	counter: number;
	issuer: string;
	account: string;
}

export const DEFAULTS = { type: 'totp', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 } as const;

// ---------------------------------------------------------------------------------------------
// Base32 (RFC 4648)

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Decode Base32, forgiving spaces, hyphens, lower case and missing padding as authenticator apps do. */
export function base32Decode(text: string): Uint8Array {
	const clean = text.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '');
	if (!clean) throw new Error('Enter a secret key.');
	const bad = [...clean].find((c) => !BASE32.includes(c));
	if (bad) {
		const hint = '0189'.includes(bad)
			? ' Base32 uses only the letters A–Z and the digits 2–7 (0 and 1 are usually O and I).'
			: ' Base32 uses only the letters A–Z and the digits 2–7.';
		throw new Error(`The secret has a character that isn’t Base32: “${bad}”.${hint}`);
	}
	if ([1, 3, 6].includes(clean.length % 8))
		throw new Error('The secret is the wrong length: a character may be missing.');
	const out = new Uint8Array(Math.floor((clean.length * 5) / 8));
	let bits = 0;
	let value = 0;
	let o = 0;
	for (const c of clean) {
		value = (value << 5) | BASE32.indexOf(c);
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (value >> bits) & 0xff;
		}
	}
	return out;
}

/** Encode Base32 without padding, as authenticator apps expect. */
export function base32Encode(bytes: Uint8Array): string {
	let out = '';
	let bits = 0;
	let value = 0;
	for (const b of bytes) {
		value = (value << 8) | b;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			out += BASE32[(value >> bits) & 31];
		}
	}
	if (bits) out += BASE32[(value << (5 - bits)) & 31];
	return out;
}

/** "JBSWY3DPEHPK3PXP" → "JBSW Y3DP EHPK 3PXP", easier to type into an app. */
export function groupSecret(secret: string): string {
	return secret.replace(/(.{4})(?=.)/g, '$1 ');
}

// ---------------------------------------------------------------------------------------------
// HOTP and TOTP

const HASHES = { SHA1: sha1, SHA256: sha256, SHA512: sha512 };

/** HOTP (RFC 4226): the code for one counter value. */
export function hotp(secret: Uint8Array, counter: number, algorithm: Algorithm = 'SHA1', digits = 6): string {
	if (!Number.isSafeInteger(counter) || counter < 0)
		throw new Error('The counter must be a whole number from 0.');
	if (!DIGITS.includes(digits)) throw new Error('Codes have 6, 7 or 8 digits.');
	const message = new Uint8Array(8);
	new DataView(message.buffer).setBigUint64(0, BigInt(counter));
	const mac = hmac(HASHES[algorithm], secret, message);
	const offset = mac[mac.length - 1]! & 0x0f;
	const binary =
		((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
	return String(binary % 10 ** digits).padStart(digits, '0');
}

export interface TotpCode {
	code: string;
	/** The time step: floor(unix seconds / period). */
	step: number;
	/** Seconds until the next code. */
	remaining: number;
}

/** TOTP (RFC 6238): the code at `time` (milliseconds since 1970). */
export function totp(
	secret: Uint8Array,
	time: number,
	{
		algorithm = 'SHA1',
		digits = 6,
		period = 30,
	}: Partial<Pick<OtpAccount, 'algorithm' | 'digits' | 'period'>> = {},
): TotpCode {
	if (!Number.isInteger(period) || period < 1)
		throw new Error('The period must be a whole number of seconds.');
	const seconds = time / 1000;
	const step = Math.floor(seconds / period);
	return { code: hotp(secret, step, algorithm, digits), step, remaining: period - (seconds % period) };
}

/** "123456" → "123 456", "12345678" → "1234 5678", "1234567" → "123 4567". */
export function formatCode(code: string): string {
	const half = Math.floor(code.length / 2);
	return `${code.slice(0, half)} ${code.slice(half)}`;
}

// ---------------------------------------------------------------------------------------------
// otpauth:// links

/** "Issuer:account" labels, with the issuer parameter winning. */
function splitLabel(label: string): { issuer: string; account: string } {
	const colon = label.indexOf(':');
	if (colon < 0) return { issuer: '', account: label.trim() };
	return { issuer: label.slice(0, colon).trim(), account: label.slice(colon + 1).trim() };
}

const safeDecode = (text: string) => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};

/** Parse an otpauth://totp/… or otpauth://hotp/… link. */
export function parseOtpauth(uri: string): OtpAccount {
	const match = /^otpauth:\/\/([a-z]+)\/([^?#]*)(?:\?([^#]*))?/i.exec(uri.trim());
	if (!match) throw new Error('This isn’t an otpauth:// link.');
	const type = match[1]!.toLowerCase();
	if (type !== 'totp' && type !== 'hotp')
		throw new Error(`“${type}” codes aren’t supported: only TOTP and HOTP.`);
	const params = new URLSearchParams(match[3] ?? '');
	const secretText = params.get('secret');
	if (!secretText) throw new Error('The link has no secret in it.');
	const label = splitLabel(safeDecode(match[2]!));
	const algorithm = (params.get('algorithm') ?? 'SHA1').toUpperCase().replace('-', '') as Algorithm;
	if (!ALGORITHMS.includes(algorithm))
		throw new Error(`The link asks for ${params.get('algorithm')}, which isn’t supported.`);
	const digits = Number(params.get('digits') ?? 6);
	if (!DIGITS.includes(digits))
		throw new Error('The link asks for codes of a length other than 6, 7 or 8 digits.');
	const period = Number(params.get('period') ?? 30);
	if (!Number.isInteger(period) || period < 1 || period > 3600)
		throw new Error('The link’s period isn’t a valid number of seconds.');
	const counterText = params.get('counter');
	if (type === 'hotp' && counterText === null) throw new Error('This HOTP link has no counter.');
	const counter = Number(counterText ?? 0);
	if (!Number.isSafeInteger(counter) || counter < 0)
		throw new Error('The link’s counter isn’t a valid number.');
	return {
		type,
		secret: base32Decode(secretText),
		algorithm,
		digits,
		period,
		counter,
		issuer: params.get('issuer')?.trim() || label.issuer,
		account: label.account,
	};
}

/** An otpauth:// link for an authenticator app, leaving out parameters at their defaults. */
export function buildOtpauth(account: OtpAccount): string {
	const issuer = account.issuer.trim();
	const name = account.account.trim();
	const label = [issuer, name].filter(Boolean).map(encodeURIComponent).join(':') || 'Account';
	const params = new URLSearchParams({ secret: base32Encode(account.secret) });
	if (issuer) params.set('issuer', issuer);
	if (account.algorithm !== 'SHA1') params.set('algorithm', account.algorithm);
	if (account.digits !== 6) params.set('digits', String(account.digits));
	if (account.type === 'totp' && account.period !== 30) params.set('period', String(account.period));
	if (account.type === 'hotp') params.set('counter', String(account.counter));
	return `otpauth://${account.type}/${label}?${params.toString().replace(/\+/g, '%20')}`;
}

// ---------------------------------------------------------------------------------------------
// Google Authenticator exports (otpauth-migration://offline?data=…): a protocol buffer.

function readVarint(bytes: Uint8Array, at: number): [number, number] {
	let value = 0;
	let shift = 0;
	for (let i = at; i < bytes.length && shift < 64; i++) {
		value += (bytes[i]! & 0x7f) * 2 ** shift;
		shift += 7;
		if (!(bytes[i]! & 0x80)) return [value, i + 1];
	}
	throw new Error('The export link is damaged.');
}

/** The fields of a protocol buffer message: number → values (numbers or bytes). */
function readMessage(bytes: Uint8Array): Map<number, (number | Uint8Array)[]> {
	const fields = new Map<number, (number | Uint8Array)[]>();
	let at = 0;
	while (at < bytes.length) {
		const [key, next] = readVarint(bytes, at);
		at = next;
		const field = Math.floor(key / 8);
		const wire = key % 8;
		let value: number | Uint8Array;
		if (wire === 0) {
			[value, at] = readVarint(bytes, at);
		} else if (wire === 2) {
			const [length, start] = readVarint(bytes, at);
			if (start + length > bytes.length) throw new Error('The export link is damaged.');
			value = bytes.subarray(start, start + length);
			at = start + length;
		} else if (wire === 1 || wire === 5) {
			// Fixed-width fields: not used by the export format, skipped.
			at += wire === 1 ? 8 : 4;
			continue;
		} else {
			throw new Error('The export link is damaged.');
		}
		fields.set(field, [...(fields.get(field) ?? []), value]);
	}
	return fields;
}

/** Every account in a Google Authenticator export link. */
export function parseMigration(uri: string): OtpAccount[] {
	const match = /^otpauth-migration:\/\/offline\/?\?(.*)$/i.exec(uri.trim());
	const data = match && new URLSearchParams(match[1]).get('data');
	if (!data) throw new Error('This export link has no data in it.');
	let bytes: Uint8Array;
	try {
		bytes = Uint8Array.from(atob(data.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/')), (c) =>
			c.charCodeAt(0),
		);
	} catch {
		throw new Error('The export link is damaged.');
	}
	const text = (v: number | Uint8Array | undefined) =>
		v instanceof Uint8Array ? new TextDecoder().decode(v) : '';
	const accounts: OtpAccount[] = [];
	for (const entry of readMessage(bytes).get(1) ?? []) {
		if (!(entry instanceof Uint8Array)) continue;
		const f = readMessage(entry);
		const secret = f.get(1)?.[0];
		if (!(secret instanceof Uint8Array) || !secret.length) continue;
		const algorithm = (['SHA1', 'SHA1', 'SHA256', 'SHA512'] as const)[Number(f.get(4)?.[0] ?? 0)];
		const label = splitLabel(text(f.get(2)?.[0]));
		accounts.push({
			type: Number(f.get(6)?.[0] ?? 2) === 1 ? 'hotp' : 'totp',
			secret: secret.slice(),
			// MD5 (4) isn't used by real services; treat unknown values as SHA-1.
			algorithm: algorithm ?? 'SHA1',
			digits: Number(f.get(5)?.[0] ?? 1) === 2 ? 8 : 6,
			period: 30,
			counter: Number(f.get(7)?.[0] ?? 0),
			issuer: text(f.get(3)?.[0]) || label.issuer,
			account: label.account,
		});
	}
	if (!accounts.length) throw new Error('This export link has no accounts in it.');
	return accounts;
}

/** Read a secret, an otpauth:// link or an export link. */
export function parseInput(
	text: string,
	defaults: Pick<OtpAccount, 'type' | 'algorithm' | 'digits' | 'period' | 'counter'>,
): OtpAccount[] {
	const trimmed = text.trim();
	if (/^otpauth-migration:/i.test(trimmed)) return parseMigration(trimmed);
	if (/^otpauth:/i.test(trimmed)) return [parseOtpauth(trimmed)];
	if (/^[a-z]+:\/\//i.test(trimmed)) throw new Error('This link isn’t an otpauth:// link with a 2FA secret.');
	return [{ ...defaults, secret: base32Decode(trimmed), issuer: '', account: '' }];
}

export type RandomBytes = (length: number) => Uint8Array;
const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** A new random secret: 20 bytes (160 bits, as RFC 4226 recommends), Base32-encoded. */
export function generateSecret(random: RandomBytes = cryptoRandom, length = 20): string {
	return base32Encode(random(length));
}

/** A label for an account: "Issuer (account)", either part, or a fallback. */
export function accountLabel(account: Pick<OtpAccount, 'issuer' | 'account'>): string {
	if (account.issuer && account.account) return `${account.issuer} (${account.account})`;
	return account.issuer || account.account || '';
}

// ---------------------------------------------------------------------------------------------
// QR codes

/** Read a QR code from RGBA pixels; tries inverted (light-on-dark) codes too. */
export function readQr(rgba: Uint8ClampedArray, width: number, height: number): string | null {
	return jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

/** A QR code for `text` as SVG path data (one unit per module) and its size in modules. */
export function qrPath(text: string, border = 2): { path: string; size: number } {
	const qr = encodeQr(text, { ecc: 'M', border });
	const parts: string[] = [];
	qr.data.forEach((row, y) => {
		let x = 0;
		while (x < row.length) {
			if (!row[x]) {
				x++;
				continue;
			}
			const start = x;
			while (x < row.length && row[x]) x++;
			parts.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
		}
	});
	return { path: parts.join(''), size: qr.size };
}

/** A standalone black-on-white SVG of a QR code. */
export function qrSvg(text: string, pixels = 8): string {
	const { path, size } = qrPath(text);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * pixels}" height="${size * pixels}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>\n`;
}
