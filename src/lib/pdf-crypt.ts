/**
 * The PDF Standard Security Handler: password checks, file keys and the encryption of strings and
 * streams, for every revision readers meet — R2 to R4 (RC4 40–128-bit, AES-128 crypt filters;
 * ISO 32000-1 §7.6) and R5/R6 (AES-256; ISO 32000-2 §7.6.4.3.3–4). Pure and free of pdf-lib:
 * ./pdf-security applies it to documents.
 *
 * AES and SHA-2 come from WebCrypto (in browsers and Node), MD5 from @noble/hashes, and RC4 is
 * written out here.
 */
import { md5 } from '@noble/hashes/legacy.js';

// ----- Bytes -----

export function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
	return diff === 0;
}

export type RandomBytes = (length: number) => Uint8Array;
export const randomBytes: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

const utf8 = (text: string) => new TextEncoder().encode(text);

/** A 32-bit integer as 4 little-endian bytes. */
function int32LE(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setInt32(0, value, true);
	return out;
}

// ----- RC4 -----

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
	const s = new Uint8Array(256);
	for (let i = 0; i < 256; i++) s[i] = i;
	for (let i = 0, j = 0; i < 256; i++) {
		j = (j + s[i]! + key[i % key.length]!) & 255;
		[s[i], s[j]] = [s[j]!, s[i]!];
	}
	const out = new Uint8Array(data.length);
	for (let n = 0, i = 0, j = 0; n < data.length; n++) {
		i = (i + 1) & 255;
		j = (j + s[i]!) & 255;
		[s[i], s[j]] = [s[j]!, s[i]!];
		out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!;
	}
	return out;
}

// ----- AES and SHA-2 (WebCrypto) -----

const source = (data: Uint8Array) => data as Uint8Array<ArrayBuffer>;
const ZERO_IV = new Uint8Array(16);

export function aesKey(key: Uint8Array): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', source(key), 'AES-CBC', false, ['encrypt', 'decrypt']);
}

/** AES-CBC with PKCS #7 padding, as PDF strings and streams use it. */
export async function aesEncrypt(key: CryptoKey, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: source(iv) }, key, source(data)));
}

/** AES-CBC without padding, of whole blocks. WebCrypto always pads, so the padding block is dropped. */
export async function aesEncryptBlocks(
	key: CryptoKey,
	iv: Uint8Array,
	data: Uint8Array,
): Promise<Uint8Array> {
	return (await aesEncrypt(key, iv, data)).subarray(0, data.length);
}

/**
 * Decrypt whole AES-CBC blocks without looking at padding. WebCrypto insists on valid PKCS #7
 * padding, so one more block is appended that decrypts to a full block of padding.
 */
export async function aesDecryptBlocks(
	key: CryptoKey,
	iv: Uint8Array,
	data: Uint8Array,
): Promise<Uint8Array> {
	if (!data.length) return new Uint8Array(0);
	const last = data.subarray(data.length - 16);
	const padding = new Uint8Array(16).map((_, i) => 16 ^ last[i]!);
	const extra = (await aesEncrypt(key, ZERO_IV, padding)).subarray(0, 16);
	const plain = await crypto.subtle.decrypt(
		{ name: 'AES-CBC', iv: source(iv) },
		key,
		source(concat(data, extra)),
	);
	return new Uint8Array(plain);
}

/**
 * Decrypt a PDF string or stream: a 16-byte IV, then AES-CBC with PKCS #7 padding. Damaged data
 * (a partial last block, bad padding) is decrypted as far as it goes rather than rejected, as
 * viewers do.
 */
export async function aesDecrypt(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
	if (data.length <= 16) return new Uint8Array(0);
	const iv = data.subarray(0, 16);
	const body = data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16);
	if (!body.length) return new Uint8Array(0);
	try {
		return new Uint8Array(
			await crypto.subtle.decrypt({ name: 'AES-CBC', iv: source(iv) }, key, source(body)),
		);
	} catch {
		const plain = await aesDecryptBlocks(key, iv, body);
		const pad = plain[plain.length - 1]!;
		const padded = pad >= 1 && pad <= 16 && plain.subarray(plain.length - pad).every((b) => b === pad);
		return padded ? plain.subarray(0, plain.length - pad) : plain;
	}
}

type ShaName = 'SHA-256' | 'SHA-384' | 'SHA-512';

export async function sha(name: ShaName, data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest(name, source(data)));
}

// ----- Passwords -----

const MAPPED_TO_NOTHING = /[­͏᠆᠋-᠍​-‍⁠︀-️﻿]/g;
const NON_ASCII_SPACE = /[   -   　]/g;

/**
 * SASLprep (RFC 4013) as R6 passwords need it: drop invisible characters, turn other spaces into
 * plain ones and normalise to NFKC. Prohibited characters are kept rather than refused.
 */
export function saslPrep(password: string): string {
	return password.replace(MAPPED_TO_NOTHING, '').replace(NON_ASCII_SPACE, ' ').normalize('NFKC');
}

/** PDFDocEncoding's characters that differ from Latin-1 (ISO 32000-1 Annex D). */
const PDF_DOC_EXTRA: Record<string, number> = Object.fromEntries(
	[
		[0x18, '˘ˇˆ˙˝˛˚˜'],
		[0x80, '•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž'],
		[0xa0, '€'],
	].flatMap(([start, chars]) => [...(chars as string)].map((char, i) => [char, (start as number) + i])),
);

/** A password in PDFDocEncoding, as R2–R4 expect; null if it has characters the encoding lacks. */
export function pdfDocEncode(text: string): Uint8Array | null {
	const out: number[] = [];
	for (const char of text) {
		const code = char.codePointAt(0)!;
		const mapped = PDF_DOC_EXTRA[char];
		if (mapped !== undefined) out.push(mapped);
		else if ((code >= 0x20 && code < 0x7f) || (code >= 0xa1 && code <= 0xff && code !== 0xad) || code === 9)
			out.push(code);
		else return null;
	}
	return new Uint8Array(out);
}

const unique = (list: (Uint8Array | null)[]): Uint8Array[] => {
	const out: Uint8Array[] = [];
	for (const item of list) if (item && !out.some((seen) => equalBytes(seen, item))) out.push(item);
	return out;
};

/** The byte strings to try for a password typed in: the spec's encoding first, then UTF-8 as some writers use. */
function passwordCandidates(password: string, revision: number): Uint8Array[] {
	if (revision >= 5) return unique([utf8(saslPrep(password)), utf8(password)].map((b) => b.subarray(0, 127)));
	return unique([pdfDocEncode(password.normalize('NFC')), utf8(password)]).map((b) => b.subarray(0, 32));
}

// ----- Permissions -----

/** What the user password allows, by bit of /P (1 = lowest). */
export const PERMISSIONS = {
	print: { bit: 3, label: 'Printing' },
	printHighQuality: { bit: 12, label: 'High-quality printing' },
	copy: { bit: 5, label: 'Copying text and images' },
	modify: { bit: 4, label: 'Editing' },
	annotate: { bit: 6, label: 'Comments' },
	fillForms: { bit: 9, label: 'Filling forms' },
	assemble: { bit: 11, label: 'Page assembly' },
	accessibility: { bit: 10, label: 'Accessibility' },
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** /P for revision 3 and later: reserved bits set, the rest as allowed. */
export function permissionValue(allowed: Iterable<Permission>): number {
	let p = 0xfffff0c0;
	for (const permission of allowed) p |= 1 << (PERMISSIONS[permission].bit - 1);
	return p | 0;
}

/**
 * What /P allows, as readers apply it: in revision 2 printing, editing, comments and copying also
 * cover high-quality printing, page assembly, forms and accessibility; later, comments still
 * imply filling forms and editing implies page assembly.
 */
export function allowedPermissions(p: number, revision: number): Set<Permission> {
	const has = (bit: number) => (p & (1 << (bit - 1))) !== 0;
	const allowed = new Set<Permission>();
	const set = (permission: Permission, on: boolean) => on && allowed.add(permission);
	set('print', has(3));
	set('modify', has(4));
	set('copy', has(5));
	set('annotate', has(6));
	if (revision <= 2) {
		set('printHighQuality', has(3));
		set('fillForms', has(6));
		set('assemble', has(4));
		set('accessibility', has(5));
	} else {
		set('printHighQuality', has(3) && has(12));
		set('fillForms', has(6) || has(9));
		set('assemble', has(4) || has(11));
		set('accessibility', has(10));
	}
	return allowed;
}

// ----- Encryption settings -----

/** How a string or stream is encrypted. */
export type CryptMethod = 'identity' | 'rc4' | 'aes-128' | 'aes-256';

/** The entries of an /Encrypt dictionary, read into plain values. */
export interface EncryptDict {
	Filter?: string;
	SubFilter?: string;
	V?: number;
	R?: number;
	Length?: number;
	O?: Uint8Array;
	U?: Uint8Array;
	OE?: Uint8Array;
	UE?: Uint8Array;
	Perms?: Uint8Array;
	P?: number;
	EncryptMetadata?: boolean;
	CF?: Record<string, { CFM?: string; Length?: number; AuthEvent?: string }>;
	StmF?: string;
	StrF?: string;
	EFF?: string;
}

export interface SecurityParams {
	v: number;
	r: number;
	/** File key length in bytes. */
	keyLength: number;
	o: Uint8Array;
	u: Uint8Array;
	oe?: Uint8Array;
	ue?: Uint8Array;
	perms?: Uint8Array;
	p: number;
	encryptMetadata: boolean;
	/** Crypt filters by name, with /Identity. Revisions before 4 have one: /StdCF, RC4. */
	filters: Record<string, CryptMethod>;
	/** The crypt filters for streams, strings and embedded files. */
	stmF: string;
	strF: string;
	eff: string;
	/** The first element of the trailer's /ID. */
	id: Uint8Array;
}

export class UnsupportedEncryptionError extends Error {}

const DAMAGED = "This PDF's encryption settings are damaged, so it can't be decrypted.";

const CFM: Record<string, CryptMethod> = { None: 'identity', V2: 'rc4', AESV2: 'aes-128', AESV3: 'aes-256' };

/** Check and complete an /Encrypt dictionary's settings; throws a readable error for ones this can't handle. */
export function securityParams(dict: EncryptDict, id: Uint8Array = new Uint8Array(0)): SecurityParams {
	const filter = dict.Filter ?? '';
	if (filter !== 'Standard') {
		if (/PubSec/i.test(filter) || /pkcs7|s3|s4|s5/i.test(dict.SubFilter ?? ''))
			throw new UnsupportedEncryptionError(
				'This PDF is locked to certificates (public-key security), not a password, so it can only be opened in an app that holds one of those certificates.',
			);
		throw new UnsupportedEncryptionError(
			`This PDF uses a security handler this tool doesn't support (${filter || 'none named'}): only password protection can be removed here.`,
		);
	}
	const v = dict.V ?? 0;
	const r = dict.R ?? 0;
	const supported =
		(v === 1 && r === 2) ||
		(v === 2 && (r === 2 || r === 3)) ||
		(v === 4 && r === 4) ||
		(v === 5 && (r === 5 || r === 6));
	if (!supported)
		throw new UnsupportedEncryptionError(
			`This PDF uses an unpublished or unknown kind of encryption (version ${v}, revision ${r}), so it can't be decrypted here.`,
		);
	if (!dict.O || !dict.U || dict.P === undefined) throw new Error(DAMAGED);

	const filters: Record<string, CryptMethod> = { Identity: 'identity' };
	let keyLength: number;
	let stmF = 'StdCF';
	let strF = 'StdCF';
	let eff = 'StdCF';
	if (v < 4) {
		filters.StdCF = 'rc4';
		keyLength = v === 1 ? 5 : Math.floor((dict.Length ?? 40) / 8);
	} else {
		for (const [name, cf] of Object.entries(dict.CF ?? {})) {
			if (name === 'Identity') continue;
			const method = CFM[cf.CFM ?? 'None'];
			if (!method)
				throw new UnsupportedEncryptionError(
					`This PDF uses a crypt filter this tool doesn't support (${cf.CFM}), so it can't be decrypted here.`,
				);
			filters[name] = method;
		}
		stmF = dict.StmF ?? 'Identity';
		strF = dict.StrF ?? 'Identity';
		eff = dict.EFF ?? stmF;
		for (const name of [stmF, strF, eff]) filters[name] ??= 'identity';
		if (v === 5) keyLength = 32;
		else {
			let bits = dict.Length ?? dict.CF?.[stmF]?.Length ?? dict.CF?.[strF]?.Length ?? 128;
			if (bits < 40) bits *= 8;
			keyLength = Math.floor(bits / 8);
		}
	}
	if (v < 5 && (keyLength < 5 || keyLength > 16)) throw new Error(DAMAGED);
	const minimum = r >= 5 ? 48 : r === 2 ? 32 : 16;
	if (dict.O.length < minimum || dict.U.length < minimum) throw new Error(DAMAGED);
	if (r >= 5 && ((dict.OE?.length ?? 0) < 32 || (dict.UE?.length ?? 0) < 32)) throw new Error(DAMAGED);
	return {
		v,
		r,
		keyLength,
		o: dict.O,
		u: dict.U,
		oe: dict.OE,
		ue: dict.UE,
		perms: dict.Perms,
		p: dict.P | 0,
		encryptMetadata: dict.EncryptMetadata ?? true,
		filters,
		stmF,
		strF,
		eff,
		id,
	};
}

/** A short name for the cipher, e.g. "AES-256" or "RC4 40-bit". */
export function describeCipher(params: SecurityParams): string {
	const methods = new Set([params.stmF, params.strF, params.eff].map((name) => params.filters[name]));
	if (methods.has('aes-256')) return 'AES-256';
	if (methods.has('aes-128')) return 'AES-128';
	if (methods.has('rc4')) return `RC4 ${params.keyLength * 8}-bit`;
	return 'No encryption';
}

// ----- Revisions 2–4 (ISO 32000-1 algorithms 2–7) -----

const PADDING = new Uint8Array([
	0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e,
	0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

const pad = (password: Uint8Array) => concat(password.subarray(0, 32), PADDING).subarray(0, 32);
const xorKey = (key: Uint8Array, n: number) => key.map((b) => b ^ n);

/** Algorithm 2: the file key from a padded user password. */
function legacyFileKey(params: SecurityParams, padded: Uint8Array): Uint8Array {
	const n = params.r === 2 ? 5 : params.keyLength;
	const noMetadata =
		params.r >= 4 && !params.encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : new Uint8Array(0);
	let hash = md5(concat(padded, params.o.subarray(0, 32), int32LE(params.p), params.id, noMetadata));
	if (params.r >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, n));
	return hash.subarray(0, n);
}

/** Algorithms 4 and 5: the /U value for a file key (its first 16 bytes from revision 3). */
function legacyUserEntry(params: SecurityParams, key: Uint8Array): Uint8Array {
	if (params.r === 2) return rc4(key, PADDING);
	let x = rc4(key, md5(concat(PADDING, params.id)));
	for (let i = 1; i <= 19; i++) x = rc4(xorKey(key, i), x);
	return x;
}

/** The RC4 key that encrypts /O, from the owner password (algorithm 3, steps a–d). */
function legacyOwnerKey(params: SecurityParams, padded: Uint8Array): Uint8Array {
	let hash = md5(padded);
	if (params.r >= 3) for (let i = 0; i < 50; i++) hash = md5(hash);
	return hash.subarray(0, params.r === 2 ? 5 : params.keyLength);
}

function legacyCheckUser(params: SecurityParams, padded: Uint8Array): Uint8Array | null {
	const key = legacyFileKey(params, padded);
	const expected = legacyUserEntry(params, key);
	return equalBytes(expected, params.u.subarray(0, expected.length)) ? key : null;
}

/** Algorithm 7: decrypt /O with the owner password to recover the user password, then check that. */
function legacyCheckOwner(params: SecurityParams, padded: Uint8Array): Uint8Array | null {
	const key = legacyOwnerKey(params, padded);
	let x = params.o.subarray(0, 32);
	if (params.r === 2) x = rc4(key, x);
	else for (let i = 19; i >= 0; i--) x = rc4(xorKey(key, i), x);
	return legacyCheckUser(params, x);
}

/** Algorithm 3: /O for new owner and user passwords. */
export function legacyOwnerEntry(params: SecurityParams, owner: Uint8Array, user: Uint8Array): Uint8Array {
	const key = legacyOwnerKey(params, pad(owner.length ? owner : user));
	let x = rc4(key, pad(user));
	if (params.r >= 3) for (let i = 1; i <= 19; i++) x = rc4(xorKey(key, i), x);
	return x;
}

/** Algorithms 2, 4 and 5: the file key and /U for a user password (with /O already set). */
export function legacyUserKey(params: SecurityParams, user: Uint8Array): { key: Uint8Array; u: Uint8Array } {
	const key = legacyFileKey(params, pad(user));
	return { key, u: concat(legacyUserEntry(params, key), new Uint8Array(32)).subarray(0, 32) };
}

// ----- Revisions 5 and 6 (ISO 32000-2 algorithms 2.A, 2.B, 8–10) -----

/** Algorithm 2.B (R6), or plain SHA-256 for Adobe's deprecated R5. */
export async function hashR6(
	password: Uint8Array,
	salt: Uint8Array,
	userKey: Uint8Array,
	revision = 6,
): Promise<Uint8Array> {
	let k = await sha('SHA-256', concat(password, salt, userKey));
	if (revision === 5) return k;
	let e: Uint8Array = new Uint8Array(0);
	for (let round = 0; round < 64 || e[e.length - 1]! > round - 32; round++) {
		const block = concat(password, k, userKey);
		const k1 = new Uint8Array(block.length * 64);
		for (let i = 0; i < 64; i++) k1.set(block, i * block.length);
		e = await aesEncryptBlocks(await aesKey(k.subarray(0, 16)), k.subarray(16, 32), k1);
		let sum = 0;
		for (let i = 0; i < 16; i++) sum += e[i]!;
		k = await sha((['SHA-256', 'SHA-384', 'SHA-512'] as const)[sum % 3]!, e);
	}
	return k.subarray(0, 32);
}

async function modernCheck(params: SecurityParams, password: Uint8Array): Promise<Authenticated | null> {
	const u48 = params.u.subarray(0, 48);
	const o = params.o;
	const unwrap = async (keySalt: Uint8Array, extra: Uint8Array, wrapped: Uint8Array) =>
		aesDecryptBlocks(
			await aesKey(await hashR6(password, keySalt, extra, params.r)),
			ZERO_IV,
			wrapped.subarray(0, 32),
		);
	if (equalBytes(await hashR6(password, o.subarray(32, 40), u48, params.r), o.subarray(0, 32)))
		return { key: await unwrap(o.subarray(40, 48), u48, params.oe!), owner: true };
	const empty = new Uint8Array(0);
	if (
		equalBytes(await hashR6(password, params.u.subarray(32, 40), empty, params.r), params.u.subarray(0, 32))
	)
		return { key: await unwrap(params.u.subarray(40, 48), empty, params.ue!), owner: false };
	return null;
}

export interface NewSecurity {
	/** Needed to open the file; empty lets anyone open it. */
	userPassword: string;
	/** Lifts the permissions; empty uses the user password. */
	ownerPassword: string;
	/** /P, e.g. from permissionValue(). */
	permissions: number;
	/** Encrypt the document's XMP metadata stream too. */
	encryptMetadata: boolean;
}

/** Algorithms 8–10: fresh R6 (AES-256) settings and file key for new passwords. */
export async function createR6(
	options: NewSecurity,
	id: Uint8Array,
	random: RandomBytes = randomBytes,
): Promise<{ params: SecurityParams; key: Uint8Array }> {
	const user = utf8(saslPrep(options.userPassword)).subarray(0, 127);
	const owner = options.ownerPassword ? utf8(saslPrep(options.ownerPassword)).subarray(0, 127) : user;
	const key = random(32);
	const wrapKey = await aesKey(key);
	const empty = new Uint8Array(0);
	const [userValidation, userKeySalt] = [random(8), random(8)];
	const u = concat(await hashR6(user, userValidation, empty), userValidation, userKeySalt);
	const ue = await aesEncryptBlocks(await aesKey(await hashR6(user, userKeySalt, empty)), ZERO_IV, key);
	const [ownerValidation, ownerKeySalt] = [random(8), random(8)];
	const o = concat(await hashR6(owner, ownerValidation, u), ownerValidation, ownerKeySalt);
	const oe = await aesEncryptBlocks(await aesKey(await hashR6(owner, ownerKeySalt, u)), ZERO_IV, key);
	const permsPlain = concat(
		int32LE(options.permissions),
		new Uint8Array([255, 255, 255, 255]),
		utf8(options.encryptMetadata ? 'T' : 'F'),
		utf8('adb'),
		random(4),
	);
	const perms = await aesEncryptBlocks(wrapKey, ZERO_IV, permsPlain);
	return {
		key,
		params: {
			v: 5,
			r: 6,
			keyLength: 32,
			o,
			u,
			oe,
			ue,
			perms,
			p: options.permissions | 0,
			encryptMetadata: options.encryptMetadata,
			filters: { Identity: 'identity', StdCF: 'aes-256' },
			stmF: 'StdCF',
			strF: 'StdCF',
			eff: 'StdCF',
			id,
		},
	};
}

/** Read /Perms with the file key: the permissions and EncryptMetadata it seals, or null if they don't check out. */
export async function readPerms(
	params: SecurityParams,
	key: Uint8Array,
): Promise<{ p: number; encryptMetadata: boolean } | null> {
	if (!params.perms || params.perms.length < 16) return null;
	const plain = await aesDecryptBlocks(await aesKey(key), ZERO_IV, params.perms.subarray(0, 16));
	if (plain[9] !== 0x61 || plain[10] !== 0x64 || plain[11] !== 0x62) return null;
	return {
		p: new DataView(plain.buffer, plain.byteOffset).getInt32(0, true),
		encryptMetadata: plain[8] === 0x54,
	};
}

// ----- Authentication -----

export interface Authenticated {
	/** The file key. */
	key: Uint8Array;
	/** True for the owner password, which lifts every restriction. */
	owner: boolean;
}

/** Check a password as the owner password, then as the user password. Null when it is neither. */
export async function authenticate(params: SecurityParams, password: string): Promise<Authenticated | null> {
	for (const candidate of passwordCandidates(password, params.r)) {
		if (params.r >= 5) {
			const result = await modernCheck(params, candidate);
			if (result) return result;
			continue;
		}
		const padded = pad(candidate);
		const asOwner = legacyCheckOwner(params, padded);
		if (asOwner) return { key: asOwner, owner: true };
		const asUser = legacyCheckUser(params, padded);
		if (asUser) return { key: asUser, owner: false };
	}
	return null;
}

// ----- Strings and streams -----

/** Encrypts and decrypts the strings and streams of one file with its file key. */
export class Cipher {
	private readonly keys = new Map<string, Promise<CryptoKey>>();

	constructor(
		readonly params: SecurityParams,
		private readonly key: Uint8Array,
		private readonly random: RandomBytes = randomBytes,
	) {}

	/** The method of a crypt filter, by name; revisions before 4 use RC4 for everything. */
	method(filter: string): CryptMethod {
		if (this.params.v < 4) return 'rc4';
		return this.params.filters[filter] ?? 'identity';
	}

	/** Algorithm 1: the key for one object (R2–R4). */
	objectKey(num: number, gen: number, aes: boolean): Uint8Array {
		const salt = aes ? new Uint8Array([0x73, 0x41, 0x6c, 0x54]) : new Uint8Array(0);
		const id = new Uint8Array([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]);
		return md5(concat(this.key, id, salt)).subarray(0, Math.min(this.key.length + 5, 16));
	}

	private aes(method: 'aes-128' | 'aes-256', num: number, gen: number): Promise<CryptoKey> {
		const tag = method === 'aes-256' ? '' : `${num} ${gen}`;
		let key = this.keys.get(tag);
		if (!key) {
			key = aesKey(method === 'aes-256' ? this.key : this.objectKey(num, gen, true));
			this.keys.set(tag, key);
		}
		return key;
	}

	async decrypt(method: CryptMethod, data: Uint8Array, num: number, gen: number): Promise<Uint8Array> {
		if (method === 'identity') return data;
		if (method === 'rc4') return rc4(this.objectKey(num, gen, false), data);
		return aesDecrypt(await this.aes(method, num, gen), data);
	}

	async encrypt(method: CryptMethod, data: Uint8Array, num: number, gen: number): Promise<Uint8Array> {
		if (method === 'identity') return data;
		if (method === 'rc4') return rc4(this.objectKey(num, gen, false), data);
		const iv = this.random(16);
		return concat(iv, await aesEncrypt(await this.aes(method, num, gen), iv, data));
	}
}
