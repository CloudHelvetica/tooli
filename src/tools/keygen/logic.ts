/**
 * X.509: PKCS#10 certificate signing requests and self-signed certificates (RSA or ECDSA keys from
 * Web Crypto, written with the DER writer in ~/lib/asn1), private keys as PKCS#8 PEM (optionally
 * encrypted with PBES2), and the input checks the page needs. No DOM.
 */
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { child, encodeDer, encodeOid, parseDer, readBitString, toHex } from '~/lib/asn1';

export type CertKeyType = 'ec-p256' | 'ec-p384' | 'rsa-2048' | 'rsa-3072' | 'rsa-4096';

export const CERT_KEY_TYPES: { value: CertKeyType; label: string }[] = [
	{ value: 'ec-p256', label: 'ECDSA P-256 (recommended)' },
	{ value: 'ec-p384', label: 'ECDSA P-384' },
	{ value: 'rsa-2048', label: 'RSA 2048-bit' },
	{ value: 'rsa-3072', label: 'RSA 3072-bit' },
	{ value: 'rsa-4096', label: 'RSA 4096-bit' },
];

export class CertError extends Error {}

// ---------------------------------------------------------------------------------------------
// DER building blocks

const encoder = new TextEncoder();
const bytes = (...values: number[]) => Uint8Array.from(values);

const seq = (...parts: Uint8Array[]) => encodeDer(0x30, ...parts);
const set = (...parts: Uint8Array[]) => encodeDer(0x31, ...parts);
const octets = (value: Uint8Array) => encodeDer(0x04, value);
const bitString = (value: Uint8Array, unusedBits = 0) => encodeDer(0x03, bytes(unusedBits), value);
const NULL = bytes(0x05, 0x00);
const TRUE = bytes(0x01, 0x01, 0xff);
/** Context-specific tag [n]; constructed for EXPLICIT tagging and SEQUENCE-like contents. */
const tagged = (n: number, constructed: boolean, ...parts: Uint8Array[]) =>
	encodeDer(0x80 | (constructed ? 0x20 : 0) | n, ...parts);

/** INTEGER from unsigned big-endian bytes, in minimal two's complement form. */
function integer(value: Uint8Array): Uint8Array {
	let start = 0;
	while (start < value.length - 1 && value[start] === 0) start++;
	const digits = value.subarray(start);
	return digits[0]! & 0x80 ? encodeDer(0x02, bytes(0), digits) : encodeDer(0x02, digits);
}

const smallInteger = (value: number) =>
	integer(bytes(...(value > 255 ? [value >> 8, value & 0xff] : [value])));

/** UTCTime through 2049, GeneralizedTime from 2050 (RFC 5280, 4.1.2.5). */
export function encodeTime(date: Date): Uint8Array {
	const iso = date.toISOString();
	const digits = iso.slice(0, 19).replace(/[-T:]/g, '');
	const year = date.getUTCFullYear();
	if (year >= 1950 && year < 2050) return encodeDer(0x17, encoder.encode(`${digits.slice(2)}Z`));
	return encodeDer(0x18, encoder.encode(`${digits}Z`));
}

// ---------------------------------------------------------------------------------------------
// Names

export type SubjectField = 'CN' | 'O' | 'OU' | 'L' | 'ST' | 'C' | 'emailAddress';

export type Subject = Partial<Record<SubjectField, string>>;

/** Attribute types in the order they appear in the name (most general first, as OpenSSL writes them). */
const NAME_FIELDS: { field: SubjectField; oid: string; label: string; max: number }[] = [
	{ field: 'C', oid: '2.5.4.6', label: 'Country', max: 2 },
	{ field: 'ST', oid: '2.5.4.8', label: 'State or province', max: 128 },
	{ field: 'L', oid: '2.5.4.7', label: 'Locality', max: 128 },
	{ field: 'O', oid: '2.5.4.10', label: 'Organisation', max: 64 },
	{ field: 'OU', oid: '2.5.4.11', label: 'Organisational unit', max: 64 },
	{ field: 'CN', oid: '2.5.4.3', label: 'Common name', max: 64 },
	{ field: 'emailAddress', oid: '1.2.840.113549.1.9.1', label: 'Email address', max: 255 },
];

/** Trimmed subject fields, or the first problem with them. */
export function checkSubject(subject: Subject): { subject: Subject; problem?: string } {
	const clean: Subject = {};
	for (const { field, label, max } of NAME_FIELDS) {
		const value = (subject[field] ?? '').trim();
		if (!value) continue;
		if (field === 'C' && !/^[A-Za-z]{2}$/.test(value)) {
			return { subject: clean, problem: 'Country must be a two-letter code such as GB or CH.' };
		}
		if ([...value].length > max) {
			return { subject: clean, problem: `${label} can be at most ${max} characters.` };
		}
		if (field === 'emailAddress' && !/^[\x21-\x7e]+@[\x21-\x7e]+$/.test(value)) {
			return { subject: clean, problem: 'The email address must be plain ASCII, like name@example.com.' };
		}
		clean[field] = field === 'C' ? value.toUpperCase() : value;
	}
	return { subject: clean };
}

/** A Name: one attribute per RDN. Country is a PrintableString, email an IA5String, the rest UTF-8. */
export function encodeName(subject: Subject): Uint8Array {
	const rdns: Uint8Array[] = [];
	for (const { field, oid } of NAME_FIELDS) {
		const value = subject[field];
		if (!value) continue;
		const tag = field === 'C' ? 0x13 : field === 'emailAddress' ? 0x16 : 0x0c;
		rdns.push(set(seq(encodeOid(oid), encodeDer(tag, encoder.encode(value)))));
	}
	return seq(...rdns);
}

// ---------------------------------------------------------------------------------------------
// Subject alternative names

export interface AltName {
	type: 'DNS' | 'IP' | 'Email' | 'URI';
	/** As shown, e.g. "xn--bcher-kva.example" or "2001:db8::1". */
	value: string;
	/** The GeneralName contents: ASCII text, or the address bytes for IP. */
	data: Uint8Array;
}

function ipv4(text: string): Uint8Array | undefined {
	const parts = text.split('.');
	if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255))
		return undefined;
	return Uint8Array.from(parts, Number);
}

function ipv6(text: string): Uint8Array | undefined {
	if (!/^[0-9a-fA-F:.]+$/.test(text) || !text.includes(':')) return undefined;
	const halves = text.split('::');
	if (halves.length > 2) return undefined;
	const groups = (part: string): number[] | undefined => {
		if (part === '') return [];
		const out: number[] = [];
		const items = part.split(':');
		for (const [i, item] of items.entries()) {
			if (i === items.length - 1 && item.includes('.')) {
				const v4 = ipv4(item);
				if (!v4) return undefined;
				out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
			} else if (/^[0-9a-fA-F]{1,4}$/.test(item)) {
				out.push(parseInt(item, 16));
			} else {
				return undefined;
			}
		}
		return out;
	};
	const head = groups(halves[0]!);
	const tail = halves.length === 2 ? groups(halves[1]!) : [];
	if (!head || !tail) return undefined;
	const missing = 8 - head.length - tail.length;
	if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
	const all = [...head, ...new Array<number>(missing).fill(0), ...tail];
	const out = new Uint8Array(16);
	all.forEach((group, i) => {
		out[2 * i] = group >> 8;
		out[2 * i + 1] = group & 0xff;
	});
	return out;
}

function formatIpv6(address: Uint8Array): string {
	const groups = Array.from({ length: 8 }, (_, i) =>
		((address[2 * i]! << 8) | address[2 * i + 1]!).toString(16),
	);
	// Compress the longest run of two or more zero groups (RFC 5952).
	let best = { start: -1, length: 1 };
	for (let i = 0; i < 8;) {
		let j = i;
		while (j < 8 && groups[j] === '0') j++;
		if (j - i > best.length) best = { start: i, length: j - i };
		i = j === i ? i + 1 : j;
	}
	if (best.start < 0) return groups.join(':');
	const left = groups.slice(0, best.start).join(':');
	const right = groups.slice(best.start + best.length).join(':');
	return `${left}::${right}`;
}

const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;

/** A domain name in ASCII (international names become punycode), or undefined if it is not one. */
function domain(text: string): string | undefined {
	const wildcard = text.startsWith('*.');
	const rest = (wildcard ? text.slice(2) : text).replace(/\.$/, '');
	if (rest === '' || /[\s/\\?#@:[\]%]/.test(rest)) return undefined;
	let ascii: string;
	try {
		ascii = new URL(`http://${rest}`).hostname;
	} catch {
		return undefined;
	}
	const labels = ascii.split('.');
	// The URL parser reads numeric names such as "1.2.3" as IPv4 addresses: not domain names.
	if (/^\d+$/.test(labels.at(-1)!) || ascii.startsWith('[') || ascii.length > 253) return undefined;
	if (!labels.every((label) => LABEL.test(label))) return undefined;
	return wildcard ? `*.${ascii}` : ascii;
}

const PREFIXES: Record<string, AltName['type']> = {
	dns: 'DNS',
	ip: 'IP',
	email: 'Email',
	uri: 'URI',
	url: 'URI',
};

/** Read one alternative name, with or without a prefix such as "DNS:" or "IP:". */
export function parseAltName(input: string): AltName | string {
	const text = input.trim();
	const prefix = /^(dns|ip|email|uri|url):\s*(.*)$/i.exec(text);
	const wanted = prefix ? PREFIXES[prefix[1]!.toLowerCase()] : undefined;
	const value = prefix ? prefix[2]!.trim() : text;
	const tryIp = (): AltName | undefined => {
		const bare = value.replace(/^\[(.*)\]$/, '$1');
		const v4 = ipv4(bare);
		if (v4) return { type: 'IP', value: bare, data: v4 };
		const v6 = ipv6(bare);
		return v6 && { type: 'IP', value: formatIpv6(v6), data: v6 };
	};
	if (wanted === 'IP' || (!wanted && (ipv4(value) || ipv6(value.replace(/^\[(.*)\]$/, '$1'))))) {
		return tryIp() ?? `"${value}" is not an IP address.`;
	}
	if (wanted === 'URI' || (!wanted && /^[a-z][a-z0-9+.-]*:\/\//i.test(value))) {
		try {
			const href = new URL(value).href;
			return { type: 'URI', value: href, data: encoder.encode(href) };
		} catch {
			return `"${value}" is not a valid URI.`;
		}
	}
	if (wanted === 'Email' || (!wanted && value.includes('@'))) {
		const at = value.lastIndexOf('@');
		const local = value.slice(0, at);
		const host = domain(value.slice(at + 1));
		if (at < 1 || !host || host.startsWith('*') || !/^[\x21-\x7e]+$/.test(local) || local.includes('@')) {
			return `"${value}" is not an email address this tool can add (the part before @ must be plain ASCII).`;
		}
		const address = `${local}@${host}`;
		return { type: 'Email', value: address, data: encoder.encode(address) };
	}
	const name = domain(value);
	if (!name) return `"${value}" is not a domain name, IP address, email address or URI.`;
	return { type: 'DNS', value: name, data: encoder.encode(name) };
}

/** Names from a list separated by new lines, commas or spaces; duplicates are dropped. */
export function parseAltNames(text: string): { names: AltName[]; problems: string[] } {
	const names: AltName[] = [];
	const problems: string[] = [];
	const seen = new Set<string>();
	for (const item of text.split(/[\s,;]+/)) {
		if (!item) continue;
		const result = parseAltName(item);
		if (typeof result === 'string') problems.push(result);
		else if (!seen.has(`${result.type}:${result.value}`)) {
			seen.add(`${result.type}:${result.value}`);
			names.push(result);
		}
	}
	return { names, problems };
}

/**
 * Browsers only look at the alternative names, so when there are none, use the common name if it
 * is a domain name or IP address.
 */
export function namesWithCommonName(names: AltName[], commonName: string | undefined): AltName[] {
	if (names.length || !commonName) return names;
	const fromCn = parseAltName(commonName);
	return typeof fromCn === 'string' || fromCn.type === 'URI' || fromCn.type === 'Email' ? [] : [fromCn];
}

const GENERAL_NAME_TAG: Record<AltName['type'], number> = { Email: 1, DNS: 2, URI: 6, IP: 7 };

// ---------------------------------------------------------------------------------------------
// Key usage and extensions

export const KEY_USAGES = [
	{ value: 'digitalSignature', label: 'Digital signature' },
	{ value: 'nonRepudiation', label: 'Non-repudiation (content commitment)' },
	{ value: 'keyEncipherment', label: 'Key encipherment (RSA only)' },
	{ value: 'dataEncipherment', label: 'Data encipherment' },
	{ value: 'keyAgreement', label: 'Key agreement (ECDSA keys)' },
	{ value: 'keyCertSign', label: 'Certificate signing' },
	{ value: 'cRLSign', label: 'CRL signing' },
] as const;

export type KeyUsage = (typeof KEY_USAGES)[number]['value'];

export const EXTENDED_KEY_USAGES = [
	{ value: 'serverAuth', label: 'TLS server', oid: '1.3.6.1.5.5.7.3.1' },
	{ value: 'clientAuth', label: 'TLS client', oid: '1.3.6.1.5.5.7.3.2' },
	{ value: 'codeSigning', label: 'Code signing', oid: '1.3.6.1.5.5.7.3.3' },
	{ value: 'emailProtection', label: 'Email (S/MIME)', oid: '1.3.6.1.5.5.7.3.4' },
	{ value: 'timeStamping', label: 'Time stamping', oid: '1.3.6.1.5.5.7.3.8' },
	{ value: 'OCSPSigning', label: 'OCSP signing', oid: '1.3.6.1.5.5.7.3.9' },
] as const;

export type ExtendedKeyUsage = (typeof EXTENDED_KEY_USAGES)[number]['value'];

export type Purpose = 'tls-server' | 'tls-client' | 'tls-both' | 'code-signing' | 'email' | 'ca' | 'custom';

export const PURPOSES: { value: Purpose; label: string }[] = [
	{ value: 'tls-server', label: 'TLS server (HTTPS)' },
	{ value: 'tls-client', label: 'TLS client' },
	{ value: 'tls-both', label: 'TLS server and client' },
	{ value: 'code-signing', label: 'Code signing' },
	{ value: 'email', label: 'Email (S/MIME)' },
	{ value: 'ca', label: 'Certificate authority (CA)' },
	{ value: 'custom', label: 'Custom' },
];

export interface Usage {
	keyUsage: KeyUsage[];
	extendedKeyUsage: ExtendedKeyUsage[];
	ca: boolean;
}

/** The usual key usages for a purpose. RSA keys also allow key encipherment (RSA key exchange). */
export function usageFor(purpose: Purpose, keyType: CertKeyType): Usage {
	const rsa = keyType.startsWith('rsa');
	const sign: KeyUsage[] = rsa ? ['digitalSignature', 'keyEncipherment'] : ['digitalSignature'];
	switch (purpose) {
		case 'tls-server':
			return { keyUsage: sign, extendedKeyUsage: ['serverAuth'], ca: false };
		case 'tls-client':
			return { keyUsage: ['digitalSignature'], extendedKeyUsage: ['clientAuth'], ca: false };
		case 'tls-both':
			return { keyUsage: sign, extendedKeyUsage: ['serverAuth', 'clientAuth'], ca: false };
		case 'code-signing':
			return { keyUsage: ['digitalSignature'], extendedKeyUsage: ['codeSigning'], ca: false };
		case 'email':
			return { keyUsage: [...sign, 'nonRepudiation'], extendedKeyUsage: ['emailProtection'], ca: false };
		case 'ca':
			return { keyUsage: ['digitalSignature', 'keyCertSign', 'cRLSign'], extendedKeyUsage: [], ca: true };
		case 'custom':
			return { keyUsage: [], extendedKeyUsage: [], ca: false };
	}
}

/** keyUsage as a DER named-bit BIT STRING: bit 0 first, trailing zero bits dropped. */
export function encodeKeyUsage(usages: readonly KeyUsage[]): Uint8Array {
	const order = KEY_USAGES.map((u) => u.value);
	let mask = 0;
	for (const usage of usages) mask |= 0x80 >> order.indexOf(usage);
	if (mask === 0) return bitString(new Uint8Array());
	let unused = 0;
	while (!((mask >> unused) & 1)) unused++;
	return bitString(bytes(mask), unused);
}

function extension(oid: string, critical: boolean, value: Uint8Array): Uint8Array {
	return critical ? seq(encodeOid(oid), TRUE, octets(value)) : seq(encodeOid(oid), octets(value));
}

export interface CertificateSettings {
	subject: Subject;
	altNames: AltName[];
	keyUsage: KeyUsage[];
	extendedKeyUsage: ExtendedKeyUsage[];
	ca: boolean;
	/** For CA certificates: how many intermediate CAs may follow. */
	pathLength?: number;
}

function extensions(settings: CertificateSettings, spki: Uint8Array, forCertificate: boolean): Uint8Array[] {
	const list: Uint8Array[] = [];
	const { ca, pathLength } = settings;
	list.push(
		extension(
			'2.5.29.19',
			true,
			seq(...(ca ? [TRUE] : []), ...(ca && pathLength !== undefined ? [smallInteger(pathLength)] : [])),
		),
	);
	if (settings.keyUsage.length) list.push(extension('2.5.29.15', true, encodeKeyUsage(settings.keyUsage)));
	if (settings.extendedKeyUsage.length) {
		const oids = settings.extendedKeyUsage.map((u) => EXTENDED_KEY_USAGES.find((e) => e.value === u)!.oid);
		list.push(extension('2.5.29.37', false, seq(...oids.map(encodeOid))));
	}
	if (settings.altNames.length) {
		// With an empty subject, the alternative names are the identity, so the extension is critical.
		const critical = Object.keys(settings.subject).length === 0;
		const names = settings.altNames.map((n) => tagged(GENERAL_NAME_TAG[n.type], false, n.data));
		list.push(extension('2.5.29.17', critical, seq(...names)));
	}
	if (forCertificate) {
		const keyId = subjectKeyId(spki);
		list.push(extension('2.5.29.14', false, octets(keyId)));
		// Self-signed: the authority is the subject itself.
		list.push(extension('2.5.29.35', false, seq(tagged(0, false, keyId))));
	}
	return list;
}

/** The SHA-1 of the subject public key bits (RFC 5280, 4.2.1.2, method 1). */
export function subjectKeyId(spki: Uint8Array): Uint8Array {
	return sha1(readBitString(child(parseDer(spki), 1)).bytes);
}

/** Problems with a combination of key and usages, for the page to show before generating. */
export function checkSettings(
	settings: CertificateSettings,
	keyType: CertKeyType,
	forCertificate: boolean,
): string[] {
	const problems: string[] = [];
	const rsa = keyType.startsWith('rsa');
	if (!settings.subject.CN && !settings.altNames.length && Object.keys(settings.subject).length === 0) {
		problems.push('Give a common name or at least one alternative name.');
	}
	if (settings.ca && !settings.subject.CN && !settings.subject.O) {
		problems.push('A CA certificate needs a common name or organisation.');
	}
	if (rsa && settings.keyUsage.includes('keyAgreement')) problems.push('Key agreement needs an ECDSA key.');
	if (!rsa && settings.keyUsage.includes('keyEncipherment'))
		problems.push('Key encipherment needs an RSA key.');
	if (settings.ca && !settings.keyUsage.includes('keyCertSign') && settings.keyUsage.length) {
		problems.push('A CA certificate needs the certificate signing key usage.');
	}
	if (!settings.ca && settings.keyUsage.includes('keyCertSign') && forCertificate) {
		problems.push('Certificate signing is only for CA certificates: tick "This is a CA".');
	}
	if (
		settings.pathLength !== undefined &&
		(!Number.isInteger(settings.pathLength) || settings.pathLength < 0 || settings.pathLength > 100)
	) {
		problems.push('The path length must be a whole number from 0 to 100.');
	}
	return problems;
}

// ---------------------------------------------------------------------------------------------
// Keys and signatures

export interface CertKeys {
	keyType: CertKeyType;
	keys: CryptoKeyPair;
	/** DER SubjectPublicKeyInfo. */
	spki: Uint8Array;
}

function keyAlgorithm(keyType: CertKeyType): RsaHashedKeyGenParams | EcKeyGenParams {
	if (keyType === 'ec-p256') return { name: 'ECDSA', namedCurve: 'P-256' };
	if (keyType === 'ec-p384') return { name: 'ECDSA', namedCurve: 'P-384' };
	return {
		name: 'RSASSA-PKCS1-v1_5',
		modulusLength: Number(keyType.slice(4)),
		publicExponent: bytes(1, 0, 1),
		hash: 'SHA-256',
	};
}

export async function generateCertKeys(keyType: CertKeyType): Promise<CertKeys> {
	const keys = (await crypto.subtle.generateKey(keyAlgorithm(keyType), true, [
		'sign',
		'verify',
	])) as CryptoKeyPair;
	return { keyType, keys, spki: new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)) };
}

/** AlgorithmIdentifier for the signature: SHA-256 with RSA, or ECDSA with the curve's hash. */
function signatureAlgorithm(keyType: CertKeyType): Uint8Array {
	if (keyType === 'ec-p256') return seq(encodeOid('1.2.840.10045.4.3.2'));
	if (keyType === 'ec-p384') return seq(encodeOid('1.2.840.10045.4.3.3'));
	return seq(encodeOid('1.2.840.113549.1.1.11'), NULL);
}

async function sign(keys: CertKeys, data: Uint8Array): Promise<Uint8Array> {
	const { keyType } = keys;
	const params =
		keyType === 'ec-p256'
			? { name: 'ECDSA', hash: 'SHA-256' }
			: keyType === 'ec-p384'
				? { name: 'ECDSA', hash: 'SHA-384' }
				: { name: 'RSASSA-PKCS1-v1_5' };
	const signature = new Uint8Array(
		await crypto.subtle.sign(params, keys.keys.privateKey, data as BufferSource),
	);
	if (!keyType.startsWith('ec')) return signature;
	// Web Crypto gives r and s side by side; X.509 wants SEQUENCE { INTEGER r, INTEGER s }.
	const half = signature.length / 2;
	return seq(integer(signature.subarray(0, half)), integer(signature.subarray(half)));
}

async function signed(keys: CertKeys, tbs: Uint8Array): Promise<Uint8Array> {
	return seq(tbs, signatureAlgorithm(keys.keyType), bitString(await sign(keys, tbs)));
}

/** A PKCS#10 certificate signing request, DER. */
export async function createCsr(keys: CertKeys, settings: CertificateSettings): Promise<Uint8Array> {
	const requested = extensions(settings, keys.spki, false);
	const attributes = tagged(
		0,
		true,
		// extensionRequest (PKCS#9): the extensions the CA is asked to include.
		seq(encodeOid('1.2.840.113549.1.9.14'), set(seq(...requested))),
	);
	const info = seq(smallInteger(0), encodeName(settings.subject), keys.spki, attributes);
	return signed(keys, info);
}

/** A random, positive 16-byte serial number. */
export function randomSerial(): Uint8Array {
	const serial = crypto.getRandomValues(new Uint8Array(16));
	serial[0] = serial[0]! & 0x7f || 0x01;
	return serial;
}

export interface Validity {
	notBefore: Date;
	notAfter: Date;
	serial?: Uint8Array;
}

/** A self-signed X.509 v3 certificate, DER. */
export async function createCertificate(
	keys: CertKeys,
	settings: CertificateSettings,
	validity: Validity,
): Promise<Uint8Array> {
	const name = encodeName(settings.subject);
	const tbs = seq(
		tagged(0, true, smallInteger(2)),
		integer(validity.serial ?? randomSerial()),
		signatureAlgorithm(keys.keyType),
		name,
		seq(encodeTime(validity.notBefore), encodeTime(validity.notAfter)),
		name,
		keys.spki,
		tagged(3, true, seq(...extensions(settings, keys.spki, true))),
	);
	return signed(keys, tbs);
}

/** Validity from now for a number of days; dates are whole seconds, as DER times have no fractions. */
export function validityFor(days: number, now = new Date()): Validity {
	const notBefore = new Date(Math.floor(now.getTime() / 1000) * 1000);
	return { notBefore, notAfter: new Date(notBefore.getTime() + days * 86_400_000) };
}

// ---------------------------------------------------------------------------------------------
// PEM and private keys

export function pem(label: string, der: Uint8Array): string {
	let binary = '';
	for (const b of der) binary += String.fromCharCode(b);
	const lines = btoa(binary).match(/.{1,64}/g) ?? [];
	return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** PBKDF2 iterations for encrypted private keys (OWASP's 2023 figure for PBKDF2-HMAC-SHA256). */
export const PBKDF2_ITERATIONS = 600_000;

export interface EncryptOptions {
	passphrase?: string;
	iterations?: number;
	/** Fixed values, for tests; random by default. */
	salt?: Uint8Array;
	iv?: Uint8Array;
}

/**
 * The private key as PKCS#8 PEM ("PRIVATE KEY"), or with a passphrase as an encrypted PKCS#8 key
 * ("ENCRYPTED PRIVATE KEY": PBES2 with PBKDF2-HMAC-SHA256 and AES-256-CBC), which OpenSSL reads.
 */
export async function privateKeyPem(privateKey: CryptoKey, options: EncryptOptions = {}): Promise<string> {
	const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
	if (!options.passphrase) return pem('PRIVATE KEY', pkcs8);
	const iterations = options.iterations ?? PBKDF2_ITERATIONS;
	const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
	const iv = options.iv ?? crypto.getRandomValues(new Uint8Array(16));
	const base = await crypto.subtle.importKey('raw', encoder.encode(options.passphrase), 'PBKDF2', false, [
		'deriveKey',
	]);
	const aes = await crypto.subtle.deriveKey(
		{ name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
		base,
		{ name: 'AES-CBC', length: 256 },
		false,
		['encrypt'],
	);
	const encrypted = new Uint8Array(
		await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv as BufferSource }, aes, pkcs8 as BufferSource),
	);
	const algorithm = seq(
		encodeOid('1.2.840.113549.1.5.13'), // PBES2
		seq(
			seq(
				encodeOid('1.2.840.113549.1.5.12'), // PBKDF2
				seq(octets(salt), integer(uint32(iterations)), seq(encodeOid('1.2.840.113549.2.9'), NULL)),
			),
			seq(encodeOid('2.16.840.1.101.3.4.1.42'), octets(iv)), // AES-256-CBC
		),
	);
	return pem('ENCRYPTED PRIVATE KEY', seq(algorithm, octets(encrypted)));
}

function uint32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value);
	return out;
}

/** SHA-256 fingerprint of DER, as "AB:CD:…" (what openssl x509 -fingerprint -sha256 prints). */
export function derFingerprint(der: Uint8Array): string {
	return toHex(sha256(der));
}

/** File name stem from the common name: "*.example.com" → "wildcard.example.com". */
export function fileStem(subject: Subject, altNames: AltName[]): string {
	const source = subject.CN || altNames[0]?.value || 'certificate';
	const stem = source
		.replace(/^\*\./, 'wildcard.')
		.replace(/[^A-Za-z0-9._-]+/g, '-')
		.replace(/^[-.]+|[-.]+$/g, '')
		.slice(0, 60);
	return stem || 'certificate';
}
