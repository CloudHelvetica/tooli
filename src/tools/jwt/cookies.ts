/**
 * Reads `Cookie` and `Set-Cookie` headers: attributes, security problems, and what is inside the
 * values (tokens, JSON, Express and Flask signed cookies). Runs in the browser and in Node.
 */
import { base64ToBytes, bytesToBase64Url } from '~/lib/asn1';
import { decodeJwt } from './logic';

export interface Issue {
	/** `error`: browsers reject the cookie; `warning`: a security or lifetime risk; `info`: good to know. */
	level: 'error' | 'warning' | 'info';
	text: string;
}

export interface Cookie {
	name: string;
	value: string;
	/** Whether it came from a Set-Cookie header, which is the only one that carries attributes. */
	set: boolean;
	/** Attributes as given, in order: ["Path", "/"], ["HttpOnly", ""]. */
	attributes: [name: string, value: string][];
	/** Bytes of name and value, which browsers limit to 4096. */
	size: number;
	issues: Issue[];
}

const ATTRIBUTES: Record<string, string> = {
	expires: 'Expires',
	'max-age': 'Max-Age',
	domain: 'Domain',
	path: 'Path',
	secure: 'Secure',
	httponly: 'HttpOnly',
	samesite: 'SameSite',
	partitioned: 'Partitioned',
	priority: 'Priority',
};
const MAX_SIZE = 4096;
/** Browsers cap a cookie's lifetime at 400 days (RFC 6265bis). */
const MAX_DAYS = 400;

function splitPair(text: string): [string, string] {
	const equals = text.indexOf('=');
	if (equals === -1) return [text.trim(), ''];
	return [text.slice(0, equals).trim(), text.slice(equals + 1).trim()];
}

function audit(cookie: Omit<Cookie, 'issues'>, now: number): Issue[] {
	const issues: Issue[] = [];
	const add = (level: Issue['level'], text: string) => issues.push({ level, text });
	if (!cookie.name) add('error', 'It has no name.');
	if (cookie.size > MAX_SIZE)
		add('error', `Name and value take ${cookie.size} bytes. Browsers refuse cookies over ${MAX_SIZE}.`);
	if (!cookie.set) return issues;

	const get = (name: string) => cookie.attributes.findLast(([key]) => key === name)?.[1];
	const secure = get('Secure') !== undefined;
	const sameSite = get('SameSite')?.toLowerCase();
	const domain = get('Domain');
	if (cookie.name.toLowerCase().startsWith('__host-')) {
		const missing = [
			!secure && 'Secure',
			get('Path') !== '/' && 'Path=/',
			domain && 'no Domain attribute',
		].filter(Boolean);
		if (missing.length)
			add('error', `The __Host- prefix requires ${missing.join(' and ')}, so browsers refuse it.`);
	} else if (cookie.name.toLowerCase().startsWith('__secure-') && !secure) {
		add('error', 'The __Secure- prefix requires Secure, so browsers refuse it.');
	}
	if (sameSite === 'none' && !secure) add('error', 'SameSite=None requires Secure, so browsers refuse it.');
	else if (get('Partitioned') !== undefined && !secure)
		add('error', 'Partitioned requires Secure, so browsers refuse it.');
	else if (!secure) add('warning', 'No Secure: it is also sent over unencrypted HTTP.');
	if (get('HttpOnly') === undefined)
		add('warning', 'No HttpOnly: scripts on the page can read it, so an XSS bug can steal it.');
	if (sameSite === undefined) add('info', 'No SameSite: Chrome treats it as Lax, other browsers may not.');
	else if (sameSite === 'none') add('warning', 'SameSite=None: it is sent with requests from other sites.');
	else if (sameSite !== 'lax' && sameSite !== 'strict')
		add('warning', `SameSite “${get('SameSite')}” is not Strict, Lax or None, so it is ignored.`);
	if (domain) add('info', `Every subdomain of ${domain.replace(/^\./, '')} receives it.`);

	const maxAge = get('Max-Age');
	const expires = get('Expires');
	let seconds: number | undefined;
	if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) seconds = Number(maxAge);
	else if (maxAge !== undefined) add('warning', `Max-Age “${maxAge}” is not a number, so it is ignored.`);
	if (seconds === undefined && expires !== undefined) {
		const at = Date.parse(expires);
		if (Number.isNaN(at)) add('warning', `Expires “${expires}” is not a date, so it is ignored.`);
		else seconds = (at - now) / 1000;
	}
	if (seconds === undefined) add('info', 'No expiry: it lasts until the browser is closed.');
	else if (seconds <= 0) add('info', 'It expires right away: this deletes the cookie.');
	else if (seconds > MAX_DAYS * 86_400)
		add('info', `It asks for ${Math.round(seconds / 86_400)} days; browsers cap that at ${MAX_DAYS}.`);
	return issues;
}

/**
 * Parse pasted headers, one per line: `Cookie: a=1; b=2`, `Set-Cookie: a=1; Path=/`, the same
 * without the name, or lines copied from curl -v ("< set-cookie: …").
 */
export function parseCookies(text: string, now = Date.now()): Cookie[] {
	const cookies: Cookie[] = [];
	const bytes = (s: string) => new TextEncoder().encode(s).length;
	const push = (pair: string, set: boolean, attributes: Cookie['attributes'] = []) => {
		const [name, value] = splitPair(pair);
		const cookie = { name, value, set, attributes, size: bytes(name) + bytes(value) };
		cookies.push({ ...cookie, issues: audit(cookie, now) });
	};
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/^\s*[<>]\s+/, '').trim();
		if (!line) continue;
		const header = /^(set-cookie|cookie)\s*:\s*/i.exec(line);
		const body = header ? line.slice(header[0].length) : line;
		const pieces = body.split(';').map((piece) => piece.trim());
		const isAttribute = (piece: string) => splitPair(piece)[0].toLowerCase() in ATTRIBUTES;
		const set = header
			? header[1]!.toLowerCase() === 'set-cookie'
			: pieces.length > 1 && pieces.slice(1).some(isAttribute);
		if (set) {
			const attributes = pieces
				.slice(1)
				.filter(Boolean)
				.map((piece): [string, string] => {
					const [name, value] = splitPair(piece);
					return [ATTRIBUTES[name.toLowerCase()] ?? name, value];
				});
			push(pieces[0]!, true, attributes);
		} else {
			if (!header && !body.includes('=')) continue;
			for (const piece of pieces) if (piece) push(piece, false);
		}
	}
	if (!cookies.length && text.trim())
		throw new Error('No cookies found. Paste a Cookie or Set-Cookie header, such as “session=abc; Path=/”.');
	return cookies;
}

export type SignedKind = 'express' | 'flask';

export interface CookieContent {
	/** What the value holds, e.g. "JSON Web Token". */
	kind: string;
	/** The readable content, when it differs from the raw value. */
	text?: string;
	/** A token to open in the decoder. */
	jwt?: string;
	/** Signed cookies whose signature can be checked with the secret. */
	signed?: { kind: SignedKind; data: string; signature: string; at?: Date };
}

const pretty = (json: string): string | null => {
	try {
		const value: unknown = JSON.parse(json);
		return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : null;
	} catch {
		return null;
	}
};

function utf8(bytes: Uint8Array): string | null {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

function percentDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function isJwt(value: string): boolean {
	try {
		decodeJwt(value);
		return true;
	} catch {
		return false;
	}
}

const MAX_INFLATED = 1024 * 1024;

/** Inflate zlib data, giving up past 1 MB. */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > MAX_INFLATED) {
			await reader.cancel();
			throw new Error('The cookie unpacks to more than 1 MB.');
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

/** Work out what a cookie's value holds. */
export async function readValue(raw: string): Promise<CookieContent> {
	const value = percentDecode(raw.replace(/^"(.*)"$/, '$1'));
	const token = value.replace(/^Bearer\s+/i, '');
	if (isJwt(token)) return { kind: 'JSON Web Token', jwt: token };

	// Express (cookie-signature): "s:" + value + "." + HMAC-SHA256 in base64 without padding.
	const express = /^s:([\s\S]*)\.([A-Za-z0-9+/]{43})$/.exec(value);
	if (express) {
		const inner = express[1]!;
		return {
			kind: 'Express signed cookie',
			text: pretty(inner.replace(/^j:/, '')) ?? inner,
			signed: { kind: 'express', data: inner, signature: express[2]! },
		};
	}

	// Flask (itsdangerous): payload.timestamp.HMAC-SHA1, with a leading dot when zlib-compressed.
	const flask = /^((\.?)([\w-]+)\.([\w-]{4,8}))\.([\w-]{27})$/.exec(value);
	if (flask) {
		try {
			let bytes = base64ToBytes(flask[3]!);
			if (flask[2]) bytes = await inflate(bytes);
			const json = pretty(utf8(bytes) ?? '');
			if (json) {
				const seconds = base64ToBytes(flask[4]!).reduce((n, byte) => n * 256 + byte, 0);
				return {
					kind: 'Flask session cookie',
					text: json,
					signed: { kind: 'flask', data: flask[1]!, signature: flask[5]!, at: new Date(seconds * 1000) },
				};
			}
		} catch {
			/* not a Flask session after all */
		}
	}

	const json = pretty(value.replace(/^j:/, ''));
	if (json) return { kind: 'JSON', text: json };
	if (value.length >= 8 && /^[\w+/-]+={0,2}$/.test(value)) {
		try {
			const inner = pretty(utf8(base64ToBytes(value)) ?? '');
			if (inner) return { kind: 'JSON in Base64', text: inner };
		} catch {
			/* not Base64 */
		}
	}
	return value === raw ? { kind: 'Text' } : { kind: 'Text', text: value };
}

async function hmac(hash: string, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const params = { name: 'HMAC', hash };
	const cryptoKey = await crypto.subtle.importKey('raw', key as BufferSource, params, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data as BufferSource));
}

/** Check a signed cookie with the app's secret (Express `secret`, Flask `SECRET_KEY`). */
export async function checkSigned(
	signed: NonNullable<CookieContent['signed']>,
	secret: string,
): Promise<boolean> {
	const encode = (text: string) => new TextEncoder().encode(text);
	if (!secret) return false;
	if (signed.kind === 'express') {
		const expected = bytesToBase64Url(await hmac('SHA-256', encode(secret), encode(signed.data)));
		return expected === signed.signature.replace(/\+/g, '-').replace(/\//g, '_');
	}
	const key = await hmac('SHA-1', encode(secret), encode('cookie-session'));
	return bytesToBase64Url(await hmac('SHA-1', key, encode(signed.data))) === signed.signature;
}
