import { sha1 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
	Asn1Error,
	base64ToBytes,
	bitLength,
	child,
	CLASS,
	integerBytes,
	is,
	parseDer,
	parsePem,
	readBitString,
	readBoolean,
	readInteger,
	readOid,
	readString,
	readTime,
	TAG,
	toHex,
	type Asn1,
} from '~/lib/asn1';

// ---------------------------------------------------------------------------------------------
// Object identifiers

const NAME_ATTRIBUTES: Record<string, string> = {
	'2.5.4.3': 'CN',
	'2.5.4.4': 'SN',
	'2.5.4.5': 'serialNumber',
	'2.5.4.6': 'C',
	'2.5.4.7': 'L',
	'2.5.4.8': 'ST',
	'2.5.4.9': 'street',
	'2.5.4.10': 'O',
	'2.5.4.11': 'OU',
	'2.5.4.12': 'title',
	'2.5.4.15': 'businessCategory',
	'2.5.4.17': 'postalCode',
	'2.5.4.42': 'GN',
	'2.5.4.97': 'organizationIdentifier',
	'1.2.840.113549.1.9.1': 'emailAddress',
	'0.9.2342.19200300.100.1.1': 'UID',
	'0.9.2342.19200300.100.1.25': 'DC',
	'1.3.6.1.4.1.311.60.2.1.1': 'jurisdictionL',
	'1.3.6.1.4.1.311.60.2.1.2': 'jurisdictionST',
	'1.3.6.1.4.1.311.60.2.1.3': 'jurisdictionC',
};

const SIGNATURE_ALGORITHMS: Record<string, string> = {
	'1.2.840.113549.1.1.4': 'MD5 with RSA (insecure)',
	'1.2.840.113549.1.1.5': 'SHA-1 with RSA (weak)',
	'1.2.840.113549.1.1.10': 'RSA-PSS',
	'1.2.840.113549.1.1.11': 'SHA-256 with RSA',
	'1.2.840.113549.1.1.12': 'SHA-384 with RSA',
	'1.2.840.113549.1.1.13': 'SHA-512 with RSA',
	'1.2.840.10045.4.1': 'ECDSA with SHA-1 (weak)',
	'1.2.840.10045.4.3.2': 'ECDSA with SHA-256',
	'1.2.840.10045.4.3.3': 'ECDSA with SHA-384',
	'1.2.840.10045.4.3.4': 'ECDSA with SHA-512',
	'1.3.101.112': 'Ed25519',
	'1.3.101.113': 'Ed448',
	'1.2.840.10040.4.3': 'DSA with SHA-1 (weak)',
	'2.16.840.1.101.3.4.3.2': 'DSA with SHA-256',
	'2.16.840.1.101.3.4.3.17': 'ML-DSA-44',
	'2.16.840.1.101.3.4.3.18': 'ML-DSA-65',
	'2.16.840.1.101.3.4.3.19': 'ML-DSA-87',
};

const CURVES: Record<string, { name: string; bits: number }> = {
	'1.2.840.10045.3.1.7': { name: 'P-256', bits: 256 },
	'1.3.132.0.34': { name: 'P-384', bits: 384 },
	'1.3.132.0.35': { name: 'P-521', bits: 521 },
	'1.3.132.0.10': { name: 'secp256k1', bits: 256 },
	'1.2.840.10045.3.1.1': { name: 'P-192', bits: 192 },
	'1.3.132.0.33': { name: 'P-224', bits: 224 },
	'1.3.36.3.3.2.8.1.1.7': { name: 'brainpoolP256r1', bits: 256 },
	'1.3.36.3.3.2.8.1.1.11': { name: 'brainpoolP384r1', bits: 384 },
	'1.3.36.3.3.2.8.1.1.13': { name: 'brainpoolP512r1', bits: 512 },
};

export const KEY_ALGORITHMS = {
	RSA: '1.2.840.113549.1.1.1',
	RSA_PSS: '1.2.840.113549.1.1.10',
	EC: '1.2.840.10045.2.1',
	ED25519: '1.3.101.112',
	ED448: '1.3.101.113',
	X25519: '1.3.101.110',
	X448: '1.3.101.111',
	DSA: '1.2.840.10040.4.1',
} as const;

const EXTENDED_KEY_USAGES: Record<string, string> = {
	'1.3.6.1.5.5.7.3.1': 'TLS server',
	'1.3.6.1.5.5.7.3.2': 'TLS client',
	'1.3.6.1.5.5.7.3.3': 'Code signing',
	'1.3.6.1.5.5.7.3.4': 'Email protection',
	'1.3.6.1.5.5.7.3.8': 'Time stamping',
	'1.3.6.1.5.5.7.3.9': 'OCSP signing',
	'1.3.6.1.5.5.7.3.17': 'IPsec IKE',
	'2.5.29.37.0': 'Any',
	'1.3.6.1.4.1.311.10.3.12': 'Document signing (Microsoft)',
	'1.3.6.1.4.1.311.20.2.2': 'Smart card logon',
	'1.3.6.1.4.1.11129.2.4.4': 'Certificate Transparency precertificate signing',
};

const KEY_USAGES = [
	'Digital signature',
	'Non-repudiation',
	'Key encipherment',
	'Data encipherment',
	'Key agreement',
	'Certificate signing',
	'CRL signing',
	'Encipher only',
	'Decipher only',
];

const POLICIES: Record<string, string> = {
	'2.23.140.1.1': 'Extended Validation (EV)',
	'2.23.140.1.2.1': 'Domain Validated (DV)',
	'2.23.140.1.2.2': 'Organization Validated (OV)',
	'2.23.140.1.2.3': 'Individual Validated (IV)',
	'2.5.29.32.0': 'Any policy',
};

const EXT = {
	SUBJECT_KEY_ID: '2.5.29.14',
	KEY_USAGE: '2.5.29.15',
	SAN: '2.5.29.17',
	BASIC_CONSTRAINTS: '2.5.29.19',
	CRL_DISTRIBUTION: '2.5.29.31',
	POLICIES: '2.5.29.32',
	AUTHORITY_KEY_ID: '2.5.29.35',
	EXTENDED_KEY_USAGE: '2.5.29.37',
	AUTHORITY_INFO: '1.3.6.1.5.5.7.1.1',
	SCT_LIST: '1.3.6.1.4.1.11129.2.4.2',
} as const;

const EXTENSION_REQUEST = '1.2.840.113549.1.9.14';
const CHALLENGE_PASSWORD = '1.2.840.113549.1.9.7';
const PKCS7_SIGNED_DATA = '1.2.840.113549.1.7.2';

// ---------------------------------------------------------------------------------------------
// Types

export interface NameAttribute {
	/** Short name like "CN", or the dotted OID when unknown. */
	type: string;
	value: string;
}

export interface PublicKeyInfo {
	algorithm: string;
	/** e.g. "RSA 2048-bit", "EC P-256", "Ed25519". */
	description: string;
	bits?: number;
	curve?: string;
	oid: string;
	/** The DER SubjectPublicKeyInfo. */
	spki: Uint8Array;
}

export interface Extensions {
	subjectAltNames: string[];
	keyUsage: string[];
	extendedKeyUsage: string[];
	basicConstraints?: { ca: boolean; pathLength?: number };
	subjectKeyId?: string;
	authorityKeyId?: string;
	ocsp: string[];
	caIssuers: string[];
	crl: string[];
	policies: string[];
	/** Signed Certificate Timestamps embedded for Certificate Transparency. */
	sctCount?: number;
	/** Critical extensions we can't read. */
	unknownCritical: string[];
}

export interface Fingerprints {
	sha256: string;
	sha1: string;
}

export interface Certificate {
	type: 'certificate';
	version: number;
	serial: string;
	signatureAlgorithm: string;
	issuer: NameAttribute[];
	subject: NameAttribute[];
	notBefore: Date;
	notAfter: Date;
	publicKey: PublicKeyInfo;
	extensions: Extensions;
	/** Issuer and subject are the same name. */
	selfIssued: boolean;
	fingerprints: Fingerprints;
	/** Raw parts, for checking signatures. */
	raw: SignedParts & { issuer: Uint8Array; subject: Uint8Array };
}

export interface CertificateRequest {
	type: 'csr';
	version: number;
	subject: NameAttribute[];
	publicKey: PublicKeyInfo;
	signatureAlgorithm: string;
	extensions: Extensions;
	hasChallengePassword: boolean;
	fingerprints: Fingerprints;
	raw: SignedParts;
}

export interface PublicKey {
	type: 'public-key';
	publicKey: PublicKeyInfo;
	fingerprints: Fingerprints;
}

export interface SignedParts {
	/** The bytes the signature covers. */
	tbs: Uint8Array;
	signatureOid: string;
	signatureParams?: Asn1;
	signature: Uint8Array;
}

export type Decoded = Certificate | CertificateRequest | PublicKey;

// ---------------------------------------------------------------------------------------------
// Parsing helpers

function fingerprints(der: Uint8Array): Fingerprints {
	return { sha256: toHex(sha256(der)), sha1: toHex(sha1(der)) };
}

export function parseName(node: Asn1): NameAttribute[] {
	if (!is(node, TAG.SEQUENCE)) throw new Asn1Error('Expected a name.');
	const out: NameAttribute[] = [];
	for (const rdn of node.children) {
		for (const atv of rdn.children) {
			const oid = readOid(child(atv, 0));
			const value = atv.children[1];
			out.push({ type: NAME_ATTRIBUTES[oid] ?? oid, value: value ? readString(value) : '' });
		}
	}
	return out;
}

/** "CN=example.com, O=Example Inc, C=US" */
export function formatName(name: NameAttribute[]): string {
	return name.map((a) => `${a.type}=${a.value}`).join(', ');
}

export function commonName(name: NameAttribute[]): string | undefined {
	return name.findLast((a) => a.type === 'CN')?.value;
}

export function parsePublicKey(node: Asn1): PublicKeyInfo {
	const algorithm = child(node, 0, TAG.SEQUENCE);
	const oid = readOid(child(algorithm, 0));
	const params = algorithm.children[1];
	const key = readBitString(child(node, 1)).bytes;
	const info = { oid, spki: node.der };
	switch (oid) {
		case KEY_ALGORITHMS.RSA:
		case KEY_ALGORITHMS.RSA_PSS: {
			const rsa = parseDer(key);
			const modulus = integerBytes(child(rsa, 0));
			const exponent = readInteger(child(rsa, 1));
			const bits = bitLength(modulus);
			const name = oid === KEY_ALGORITHMS.RSA ? 'RSA' : 'RSA-PSS';
			return { ...info, algorithm: name, bits, description: `${name} ${bits}-bit (exponent ${exponent})` };
		}
		case KEY_ALGORITHMS.EC: {
			const curveOid = params && is(params, TAG.OID) ? readOid(params) : undefined;
			const curve = curveOid ? CURVES[curveOid] : undefined;
			const name = curve?.name ?? curveOid ?? 'explicit parameters';
			return { ...info, algorithm: 'EC', curve: name, bits: curve?.bits, description: `EC ${name}` };
		}
		case KEY_ALGORITHMS.ED25519:
			return { ...info, algorithm: 'Ed25519', bits: 256, description: 'Ed25519' };
		case KEY_ALGORITHMS.ED448:
			return { ...info, algorithm: 'Ed448', bits: 456, description: 'Ed448' };
		case KEY_ALGORITHMS.X25519:
			return { ...info, algorithm: 'X25519', bits: 256, description: 'X25519' };
		case KEY_ALGORITHMS.X448:
			return { ...info, algorithm: 'X448', bits: 448, description: 'X448' };
		case KEY_ALGORITHMS.DSA: {
			const p = params?.children[0];
			const bits = p ? bitLength(integerBytes(p)) : undefined;
			return { ...info, algorithm: 'DSA', bits, description: bits ? `DSA ${bits}-bit` : 'DSA' };
		}
		default:
			return { ...info, algorithm: oid, description: SIGNATURE_ALGORITHMS[oid] ?? `Unknown (${oid})` };
	}
}

function signatureName(oid: string): string {
	return SIGNATURE_ALGORITHMS[oid] ?? oid;
}

function formatIp(bytes: Uint8Array): string {
	if (bytes.length === 4) return bytes.join('.');
	if (bytes.length === 16) {
		const groups: string[] = [];
		for (let i = 0; i < 16; i += 2) groups.push(((bytes[i]! << 8) | bytes[i + 1]!).toString(16));
		return groups.join(':').replace(/(^|:)0(:0)+(:|$)/, '::');
	}
	return toHex(bytes);
}

/** One GeneralName as "DNS: example.com", "IP: 192.0.2.1"… */
function generalName(node: Asn1): string {
	if (node.cls !== CLASS.CONTEXT) return 'Unknown name';
	const text = () => readString({ ...node, tag: TAG.IA5_STRING });
	switch (node.tag) {
		case 1:
			return `Email: ${text()}`;
		case 2:
			return `DNS: ${text()}`;
		case 4:
			return `Directory: ${formatName(parseName(child(node, 0)))}`;
		case 6:
			return `URI: ${text()}`;
		case 7:
			return `IP: ${formatIp(node.value)}`;
		case 0: {
			const oid = node.children[0] ? readOid(node.children[0]) : '';
			const value = node.children[1]?.children[0];
			const shown = value ? readString(value) : '';
			return oid === '1.3.6.1.4.1.311.20.2.3' ? `UPN: ${shown}` : `Other (${oid}): ${shown}`;
		}
		default:
			return `Name [${node.tag}]`;
	}
}

/** URIs anywhere inside a node (CRL distribution points). */
function uris(node: Asn1, out: string[] = []): string[] {
	if (node.cls === CLASS.CONTEXT && node.tag === 6 && !node.constructed) {
		out.push(readString({ ...node, tag: TAG.IA5_STRING }));
	}
	for (const c of node.children) uris(c, out);
	return out;
}

function countScts(value: Uint8Array): number {
	// An OCTET STRING holding a TLS-encoded list: 2-byte total length, then 2-byte length + SCT each.
	const inner = parseDer(value);
	const list = inner.value;
	if (list.length < 2) return 0;
	let pos = 2;
	let count = 0;
	const end = Math.min(list.length, 2 + ((list[0]! << 8) | list[1]!));
	while (pos + 2 <= end) {
		pos += 2 + ((list[pos]! << 8) | list[pos + 1]!);
		if (pos > end) break;
		count++;
	}
	return count;
}

export function parseExtensions(list: Asn1[]): Extensions {
	const ext: Extensions = {
		subjectAltNames: [],
		keyUsage: [],
		extendedKeyUsage: [],
		ocsp: [],
		caIssuers: [],
		crl: [],
		policies: [],
		unknownCritical: [],
	};
	for (const item of list) {
		const oid = readOid(child(item, 0));
		const critical = is(item.children[1], TAG.BOOLEAN) ? readBoolean(item.children[1]!) : false;
		const octets = item.children[item.children.length - 1];
		if (!is(octets, TAG.OCTET_STRING)) throw new Asn1Error('An extension is malformed.');
		const value = octets.value;
		switch (oid) {
			case EXT.SAN:
				ext.subjectAltNames = parseDer(value).children.map(generalName);
				break;
			case EXT.KEY_USAGE: {
				const { bytes } = readBitString(parseDer(value));
				ext.keyUsage = KEY_USAGES.filter((_, bit) => ((bytes[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
				break;
			}
			case EXT.EXTENDED_KEY_USAGE:
				ext.extendedKeyUsage = parseDer(value).children.map((n) => {
					const id = readOid(n);
					return EXTENDED_KEY_USAGES[id] ?? id;
				});
				break;
			case EXT.BASIC_CONSTRAINTS: {
				const seq = parseDer(value);
				const ca = is(seq.children[0], TAG.BOOLEAN) ? readBoolean(seq.children[0]!) : false;
				const lengthNode = seq.children.find((n) => is(n, TAG.INTEGER));
				ext.basicConstraints = { ca, pathLength: lengthNode ? Number(readInteger(lengthNode)) : undefined };
				break;
			}
			case EXT.SUBJECT_KEY_ID:
				ext.subjectKeyId = toHex(parseDer(value).value);
				break;
			case EXT.AUTHORITY_KEY_ID: {
				const id = parseDer(value).children.find((n) => n.cls === CLASS.CONTEXT && n.tag === 0);
				if (id) ext.authorityKeyId = toHex(id.value);
				break;
			}
			case EXT.AUTHORITY_INFO:
				for (const access of parseDer(value).children) {
					const method = readOid(child(access, 0));
					const location = generalName(child(access, 1)).replace(/^URI: /, '');
					if (method === '1.3.6.1.5.5.7.48.1') ext.ocsp.push(location);
					else if (method === '1.3.6.1.5.5.7.48.2') ext.caIssuers.push(location);
				}
				break;
			case EXT.CRL_DISTRIBUTION:
				ext.crl = uris(parseDer(value));
				break;
			case EXT.POLICIES:
				ext.policies = parseDer(value).children.map((p) => {
					const id = readOid(child(p, 0));
					return POLICIES[id] ? `${POLICIES[id]} (${id})` : id;
				});
				break;
			case EXT.SCT_LIST:
				ext.sctCount = countScts(value);
				break;
			default:
				if (critical) ext.unknownCritical.push(oid);
		}
	}
	return ext;
}

function signedParts(outer: Asn1): SignedParts {
	const algorithm = child(outer, 1, TAG.SEQUENCE);
	return {
		tbs: child(outer, 0, TAG.SEQUENCE).der,
		signatureOid: readOid(child(algorithm, 0)),
		signatureParams: algorithm.children[1],
		signature: readBitString(child(outer, 2)).bytes,
	};
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

// ---------------------------------------------------------------------------------------------
// Certificates, CSRs and keys

export function parseCertificate(der: Uint8Array): Certificate {
	const outer = parseDer(der);
	if (!is(outer, TAG.SEQUENCE) || outer.children.length !== 3) {
		throw new Asn1Error('This is not an X.509 certificate.');
	}
	const tbs = child(outer, 0, TAG.SEQUENCE);
	let i = 0;
	let version = 1;
	if (is(tbs.children[0], 0, CLASS.CONTEXT)) {
		version = Number(readInteger(child(tbs.children[0]!, 0, TAG.INTEGER))) + 1;
		i = 1;
	}
	const serial = toHex(integerBytes(child(tbs, i, TAG.INTEGER)));
	const issuerNode = child(tbs, i + 2, TAG.SEQUENCE);
	const validity = child(tbs, i + 3, TAG.SEQUENCE);
	const subjectNode = child(tbs, i + 4, TAG.SEQUENCE);
	const publicKey = parsePublicKey(child(tbs, i + 5, TAG.SEQUENCE));
	const extensionsWrapper = tbs.children.slice(i + 6).find((n) => is(n, 3, CLASS.CONTEXT));
	const parts = signedParts(outer);
	return {
		type: 'certificate',
		version,
		serial,
		signatureAlgorithm: signatureName(parts.signatureOid),
		issuer: parseName(issuerNode),
		subject: parseName(subjectNode),
		notBefore: readTime(child(validity, 0)),
		notAfter: readTime(child(validity, 1)),
		publicKey,
		extensions: parseExtensions(extensionsWrapper ? child(extensionsWrapper, 0, TAG.SEQUENCE).children : []),
		selfIssued: sameBytes(issuerNode.der, subjectNode.der),
		fingerprints: fingerprints(der),
		raw: { ...parts, issuer: issuerNode.der, subject: subjectNode.der },
	};
}

export function parseCertificateRequest(der: Uint8Array): CertificateRequest {
	const outer = parseDer(der);
	if (!is(outer, TAG.SEQUENCE) || outer.children.length !== 3) {
		throw new Asn1Error('This is not a certificate signing request.');
	}
	const info = child(outer, 0, TAG.SEQUENCE);
	const version = Number(readInteger(child(info, 0, TAG.INTEGER))) + 1;
	const subject = parseName(child(info, 1, TAG.SEQUENCE));
	const publicKey = parsePublicKey(child(info, 2, TAG.SEQUENCE));
	const attributes = info.children[3];
	let extensions = parseExtensions([]);
	let hasChallengePassword = false;
	if (attributes && is(attributes, 0, CLASS.CONTEXT)) {
		for (const attribute of attributes.children) {
			const oid = readOid(child(attribute, 0));
			const values = child(attribute, 1, TAG.SET);
			if (oid === EXTENSION_REQUEST && values.children[0]) {
				extensions = parseExtensions(values.children[0].children);
			} else if (oid === CHALLENGE_PASSWORD) {
				hasChallengePassword = true;
			}
		}
	}
	const parts = signedParts(outer);
	return {
		type: 'csr',
		version,
		subject,
		publicKey,
		signatureAlgorithm: signatureName(parts.signatureOid),
		extensions,
		hasChallengePassword,
		fingerprints: fingerprints(der),
		raw: parts,
	};
}

/** The certificates in a PKCS#7 bundle (.p7b / .p7c). */
function pkcs7Certificates(der: Uint8Array): Uint8Array[] {
	const content = parseDer(der);
	if (readOid(child(content, 0)) !== PKCS7_SIGNED_DATA)
		throw new Asn1Error('Only PKCS#7 certificate bundles are supported.');
	const signedData = child(child(content, 1, 0, CLASS.CONTEXT), 0, TAG.SEQUENCE);
	const certificates = signedData.children.find((n) => is(n, 0, CLASS.CONTEXT));
	return certificates ? certificates.children.map((c) => c.der) : [];
}

const PRIVATE_KEY_LABELS = /PRIVATE KEY/;

export interface DecodeResult {
	items: Decoded[];
	/** Things that were skipped, e.g. private keys. */
	notes: string[];
}

function decodeDer(der: Uint8Array, hint?: string): Decoded[] {
	if (hint === 'CERTIFICATE REQUEST' || hint === 'NEW CERTIFICATE REQUEST')
		return [parseCertificateRequest(der)];
	if (hint === 'PUBLIC KEY') {
		const node = parseDer(der);
		return [{ type: 'public-key', publicKey: parsePublicKey(node), fingerprints: fingerprints(der) }];
	}
	if (hint === 'PKCS7' || hint === 'CMS') return pkcs7Certificates(der).map(parseCertificate);
	if (hint === 'TRUSTED CERTIFICATE') {
		// OpenSSL appends trust settings after the certificate.
		const node = parseDer(der.subarray(0, readElementLength(der)));
		return [parseCertificate(node.der)];
	}
	if (hint) return [parseCertificate(der)];
	// No label (DER file or bare base64): try each kind in turn.
	const attempts: (() => Decoded[])[] = [
		() => [parseCertificate(der)],
		() => [parseCertificateRequest(der)],
		() => decodeDer(der, 'PUBLIC KEY'),
		() => decodeDer(der, 'PKCS7'),
	];
	for (const attempt of attempts) {
		try {
			return attempt();
		} catch {
			/* try the next kind */
		}
	}
	throw new Asn1Error('This is not a certificate, certificate request, public key or PKCS#7 bundle.');
}

/** Total length of the first DER element in `bytes`. */
function readElementLength(bytes: Uint8Array): number {
	if (bytes.length < 2) throw new Asn1Error('The data is cut short (truncated DER).');
	const first = bytes[1]!;
	if (first < 0x80) return 2 + first;
	const count = first & 0x7f;
	let length = 0;
	for (let i = 0; i < count; i++) length = length * 256 + (bytes[2 + i] ?? 0);
	return 2 + count + length;
}

/** Decode pasted PEM (one or many blocks), bare base64, or DER file bytes. */
export function decode(input: string | Uint8Array): DecodeResult {
	if (input instanceof Uint8Array) {
		if (input[0] === 0x30) return { items: decodeDer(input), notes: [] };
		input = new TextDecoder().decode(input);
	}
	const text = input.trim();
	if (text === '') return { items: [], notes: [] };
	const blocks = parsePem(text);
	if (blocks.length === 0) {
		if (/-----BEGIN /.test(text)) throw new Asn1Error('The PEM block has no matching END line.');
		let der: Uint8Array | undefined;
		try {
			der = base64ToBytes(text);
		} catch {
			/* not base64 */
		}
		if (der?.[0] !== 0x30) {
			throw new Asn1Error('Paste a PEM certificate (-----BEGIN CERTIFICATE-----…) or base64 DER.');
		}
		return { items: decodeDer(der), notes: [] };
	}
	const items: Decoded[] = [];
	const notes: string[] = [];
	for (const block of blocks) {
		if (PRIVATE_KEY_LABELS.test(block.label)) {
			notes.push(`Skipped a ${block.label.toLowerCase()}. Never share private keys.`);
			continue;
		}
		const label = block.label === 'X509 CERTIFICATE' ? 'CERTIFICATE' : block.label;
		if (
			!/^(?:CERTIFICATE|TRUSTED CERTIFICATE|CERTIFICATE REQUEST|NEW CERTIFICATE REQUEST|PUBLIC KEY|PKCS7|CMS)$/.test(
				label,
			)
		) {
			notes.push(`Skipped a ${block.label} block, which this tool doesn't read.`);
			continue;
		}
		try {
			items.push(...decodeDer(block.der, label));
		} catch (err) {
			const reason = err instanceof Error ? err.message : String(err);
			throw new Asn1Error(`Block ${items.length + notes.length + 1} (${block.label}): ${reason}`);
		}
	}
	return { items, notes };
}

// ---------------------------------------------------------------------------------------------
// Validity and chains

export type ValidityStatus = 'valid' | 'expiring' | 'expired' | 'not-yet-valid';

const DAY = 86_400_000;

function days(ms: number): string {
	const n = Math.floor(Math.abs(ms) / DAY);
	if (n === 0) {
		const hours = Math.floor(Math.abs(ms) / 3_600_000);
		return hours <= 1 ? 'less than an hour' : `${hours} hours`;
	}
	return `${n} day${n === 1 ? '' : 's'}`;
}

/** Whether a certificate is valid at `now`, and a phrase like "Expires in 80 days". */
export function validity(cert: Pick<Certificate, 'notBefore' | 'notAfter'>, now = Date.now()) {
	const before = cert.notBefore.getTime();
	const after = cert.notAfter.getTime();
	if (now < before)
		return {
			status: 'not-yet-valid' as ValidityStatus,
			text: `Not valid yet — starts in ${days(before - now)}`,
		};
	if (now > after) return { status: 'expired' as ValidityStatus, text: `Expired ${days(now - after)} ago` };
	const left = after - now;
	return {
		status: (left < 30 * DAY ? 'expiring' : 'valid') as ValidityStatus,
		text: `Valid — expires in ${days(left)}`,
	};
}

/** Whether `cert` names `issuer` as its issuer (by name, and by key ID when both have one). */
export function issuedBy(cert: Certificate, issuer: Certificate): boolean {
	if (!sameBytes(cert.raw.issuer, issuer.raw.subject)) return false;
	const aki = cert.extensions.authorityKeyId;
	const ski = issuer.extensions.subjectKeyId;
	return !aki || !ski || aki === ski;
}

// ---------------------------------------------------------------------------------------------
// Signature checks with Web Crypto

type VerifyParams = {
	import: RsaHashedImportParams | EcKeyImportParams | Algorithm;
	verify: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
};

const HASHES: Record<string, string> = {
	'1.2.840.113549.1.1.5': 'SHA-1',
	'1.2.840.113549.1.1.11': 'SHA-256',
	'1.2.840.113549.1.1.12': 'SHA-384',
	'1.2.840.113549.1.1.13': 'SHA-512',
	'1.2.840.10045.4.1': 'SHA-1',
	'1.2.840.10045.4.3.2': 'SHA-256',
	'1.2.840.10045.4.3.3': 'SHA-384',
	'1.2.840.10045.4.3.4': 'SHA-512',
};
const HASH_OIDS: Record<string, string> = {
	'1.3.14.3.2.26': 'SHA-1',
	'2.16.840.1.101.3.4.2.1': 'SHA-256',
	'2.16.840.1.101.3.4.2.2': 'SHA-384',
	'2.16.840.1.101.3.4.2.3': 'SHA-512',
};

function verifyParams(parts: SignedParts, key: PublicKeyInfo): VerifyParams | undefined {
	const oid = parts.signatureOid;
	if (oid === KEY_ALGORITHMS.ED25519) return { import: { name: 'Ed25519' }, verify: { name: 'Ed25519' } };
	const hash = HASHES[oid];
	if (oid.startsWith('1.2.840.113549.1.1.') && hash && key.algorithm === 'RSA') {
		return { import: { name: 'RSASSA-PKCS1-v1_5', hash }, verify: { name: 'RSASSA-PKCS1-v1_5' } };
	}
	if (
		oid === '1.2.840.113549.1.1.10' &&
		parts.signatureParams &&
		(key.algorithm === 'RSA' || key.algorithm === 'RSA-PSS')
	) {
		// RSASSA-PSS-params: [0] hash, [1] mask generation, [2] salt length (defaults SHA-1, 20).
		const params = parts.signatureParams;
		const field = (n: number) => params.children.find((c) => is(c, n, CLASS.CONTEXT))?.children[0];
		const hashAlg = field(0);
		const pssHash = hashAlg ? HASH_OIDS[readOid(child(hashAlg, 0))] : 'SHA-1';
		const salt = field(2);
		if (!pssHash) return undefined;
		return {
			import: { name: 'RSA-PSS', hash: pssHash },
			verify: { name: 'RSA-PSS', saltLength: salt ? Number(readInteger(salt)) : 20 },
		};
	}
	if (
		hash &&
		oid.startsWith('1.2.840.10045.4.') &&
		key.algorithm === 'EC' &&
		key.curve?.startsWith('P-') &&
		key.curve !== 'P-192' &&
		key.curve !== 'P-224'
	) {
		return { import: { name: 'ECDSA', namedCurve: key.curve }, verify: { name: 'ECDSA', hash } };
	}
	return undefined;
}

/** ECDSA signatures in X.509 are DER `SEQUENCE { r, s }`; Web Crypto wants r and s side by side. */
function ecdsaRaw(der: Uint8Array, bits: number): Uint8Array {
	const size = Math.ceil(bits / 8);
	const seq = parseDer(der);
	const out = new Uint8Array(size * 2);
	for (const [i, node] of [child(seq, 0), child(seq, 1)].entries()) {
		const bytes = integerBytes(node);
		if (bytes.length > size) throw new Asn1Error('The ECDSA signature is malformed.');
		out.set(bytes, size * (i + 1) - bytes.length);
	}
	return out;
}

export type SignatureCheck = 'valid' | 'invalid' | 'unsupported';

/** Check that `parts` was signed by the private half of `key`. */
export async function checkSignature(parts: SignedParts, key: PublicKeyInfo): Promise<SignatureCheck> {
	const params = verifyParams(parts, key);
	if (!params) return 'unsupported';
	let cryptoKey: CryptoKey;
	try {
		cryptoKey = await crypto.subtle.importKey('spki', key.spki as BufferSource, params.import, false, [
			'verify',
		]);
	} catch {
		return 'unsupported';
	}
	let signature = parts.signature;
	try {
		if (key.algorithm === 'EC') signature = ecdsaRaw(signature, key.bits ?? 256);
		const ok = await crypto.subtle.verify(
			params.verify,
			cryptoKey,
			signature as BufferSource,
			parts.tbs as BufferSource,
		);
		return ok ? 'valid' : 'invalid';
	} catch {
		return 'invalid';
	}
}
