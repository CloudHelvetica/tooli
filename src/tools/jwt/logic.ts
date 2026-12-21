/** A harmless demo token (HS256, made-up claims, expires in 2100), signed with SAMPLE_SECRET. */
export const SAMPLE_JWT =
	'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ilpvw6sgRXhhbXBsZSDinKgiLCJhZG1pbiI6dHJ1ZSwiaWF0IjoxNTE2MjM5MDIyLCJuYmYiOjE1MTYyMzkwMjIsImV4cCI6NDEwMjQ0NDgwMH0.Zh6N391LaBBf0tl5oVeIUZumHpwvkGyz6fvQyM6SYpA';

/** The secret SAMPLE_JWT is signed with. */
export const SAMPLE_SECRET = 'tooli-sample-secret-for-the-hs256-demo';

/** Example headers: a token, an Express signed cookie (secret "express-secret") and a plain one. */
export const SAMPLE_COOKIES = `Set-Cookie: __Host-token=${SAMPLE_JWT}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600
Set-Cookie: connect.sid=s%3Ahello-session.OFLQZD17gdf6821S4clHMdqV0UKEp9NpZ0iRMQrHXSY; Path=/; HttpOnly
Set-Cookie: prefs=%7B%22theme%22%3A%22dark%22%2C%22lang%22%3A%22en%22%7D; Path=/; SameSite=None`;

type JsonObject = Record<string, unknown>;

export interface DecodedJwt {
	header: JsonObject;
	payload: JsonObject;
	/** The raw base64url signature segment. */
	signature: string;
	/** `header.payload` exactly as in the token: the bytes the signature covers. */
	signingInput: string;
}

/** Decode one base64url segment to text (UTF-8 safe). */
function decodeSegment(segment: string, name: string): string {
	if (!/^[A-Za-z0-9_-]*$/.test(segment) || segment.length % 4 === 1) {
		throw new Error(`The ${name} is not valid base64url.`);
	}
	const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new Error(`The ${name} does not decode to valid UTF-8 text.`);
	}
}

function decodeObject(segment: string, name: string): JsonObject {
	const text = decodeSegment(segment, name);
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error(`The ${name} does not contain valid JSON.`);
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`The ${name} must be a JSON object.`);
	}
	return value as JsonObject;
}

/**
 * Decode a JWT (JWS compact form) into its header and payload. The signature is
 * not verified here: see `verifyJwt` in ./verify. Surrounding whitespace and a
 * leading "Bearer " are ignored.
 */
export function decodeJwt(token: string): DecodedJwt {
	const cleaned = token
		.trim()
		.replace(/^Bearer\s+/i, '')
		.replace(/\s+/g, '');
	if (cleaned === '') throw new Error('Paste a token to decode.');
	const parts = cleaned.split('.');
	if (parts.length === 5) {
		throw new Error('This looks like an encrypted token (JWE, 5 parts). Only signed JWTs can be decoded.');
	}
	if (parts.length !== 3) {
		throw new Error(`A JWT has 3 dot-separated parts (header.payload.signature) — found ${parts.length}.`);
	}
	const [header = '', payload = '', signature = ''] = parts;
	return {
		header: decodeObject(header, 'header'),
		payload: decodeObject(payload, 'payload'),
		signature,
		signingInput: `${header}.${payload}`,
	};
}

export type JwtStatus = 'valid' | 'expired' | 'not-yet-valid';

export interface JwtSummary {
	algorithm: string;
	/** Unix seconds, when the claim is present and numeric. */
	issuedAt?: number;
	notBefore?: number;
	expires?: number;
	/** Time-based status only — says nothing about the signature. */
	status: JwtStatus;
	statusText: string;
}

function numericClaim(payload: JsonObject, claim: string): number | undefined {
	const value = payload[claim];
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Summarise the algorithm and time claims relative to `now` (Unix seconds). */
export function summarizeJwt(jwt: DecodedJwt, now: number = Date.now() / 1000): JwtSummary {
	const alg = jwt.header.alg;
	const issuedAt = numericClaim(jwt.payload, 'iat');
	const notBefore = numericClaim(jwt.payload, 'nbf');
	const expires = numericClaim(jwt.payload, 'exp');

	let status: JwtStatus = 'valid';
	let statusText =
		expires === undefined ? 'Valid — no expiry set' : `Valid — expires ${relativeTime(expires, now)}`;
	if (expires !== undefined && now >= expires) {
		status = 'expired';
		statusText = `Expired ${relativeTime(expires, now)}`;
	} else if (notBefore !== undefined && now < notBefore) {
		status = 'not-yet-valid';
		statusText = `Not yet valid — starts ${relativeTime(notBefore, now)}`;
	}

	return {
		algorithm: typeof alg === 'string' && alg !== '' ? alg : '(missing)',
		issuedAt,
		notBefore,
		expires,
		status,
		statusText,
	};
}

const UNITS: [string, number][] = [
	['year', 31_557_600],
	['month', 2_629_800],
	['day', 86_400],
	['hour', 3_600],
	['minute', 60],
	['second', 1],
];

/** "in 3 days" / "2 hours ago" for a Unix-seconds timestamp relative to `now`. */
export function relativeTime(timestamp: number, now: number): string {
	const diff = timestamp - now;
	const abs = Math.abs(diff);
	if (abs < 1) return 'just now';
	for (const [unit, seconds] of UNITS) {
		if (abs >= seconds) {
			const count = Math.floor(abs / seconds);
			const phrase = `${count} ${unit}${count === 1 ? '' : 's'}`;
			return diff > 0 ? `in ${phrase}` : `${phrase} ago`;
		}
	}
	return 'just now';
}
