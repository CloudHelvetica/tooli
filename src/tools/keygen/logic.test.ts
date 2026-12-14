import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { child, parseDer, readTime } from '~/lib/asn1';
import {
	checkSignature,
	decode,
	formatName,
	type Certificate,
	type CertificateRequest,
} from '~/tools/cert-decoder/logic';
import {
	checkSettings,
	checkSubject,
	createCertificate,
	createCsr,
	derFingerprint,
	encodeKeyUsage,
	encodeName,
	encodeTime,
	fileStem,
	generateCertKeys,
	namesWithCommonName,
	parseAltName,
	parseAltNames,
	pem,
	privateKeyPem,
	randomSerial,
	subjectKeyId,
	usageFor,
	validityFor,
	type AltName,
	type CertificateSettings,
	type CertKeyType,
} from './logic';

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const names = (text: string): AltName[] => parseAltNames(text).names;

function settings(overrides: Partial<CertificateSettings> = {}): CertificateSettings {
	return {
		subject: { CN: 'www.example.com', O: 'Example Ltd', OU: 'Web', L: 'Zürich', ST: 'ZH', C: 'CH' },
		altNames: names('www.example.com example.com *.example.com 192.0.2.10 2001:db8::1 admin@example.com'),
		...usageFor('tls-server', 'ec-p256'),
		...overrides,
	};
}

const KEY_TYPES: CertKeyType[] = ['ec-p256', 'ec-p384', 'rsa-2048'];
const keyCache = new Map<CertKeyType, Awaited<ReturnType<typeof generateCertKeys>>>();
async function keysFor(type: CertKeyType) {
	if (!keyCache.has(type)) keyCache.set(type, await generateCertKeys(type));
	return keyCache.get(type)!;
}

describe('self-signed certificates', () => {
	it.each(KEY_TYPES)(
		'%s: the certificate decoder reads it back and its signature checks out',
		async (type) => {
			const keys = await keysFor(type);
			const choice = settings(usageFor('tls-server', type));
			const validity = validityFor(397, new Date('2026-03-01T12:34:56.789Z'));
			const der = await createCertificate(keys, choice, validity);
			const { items } = decode(pem('CERTIFICATE', der));
			const cert = items[0] as Certificate;
			expect(cert.type).toBe('certificate');
			expect(cert.version).toBe(3);
			expect(formatName(cert.subject)).toBe(
				'C=CH, ST=ZH, L=Zürich, O=Example Ltd, OU=Web, CN=www.example.com',
			);
			expect(cert.issuer).toEqual(cert.subject);
			expect(cert.selfIssued).toBe(true);
			expect(cert.notBefore.toISOString()).toBe('2026-03-01T12:34:56.000Z');
			expect(cert.notAfter.toISOString()).toBe('2027-04-02T12:34:56.000Z');
			expect(cert.publicKey.description).toBe(
				{ 'ec-p256': 'EC P-256', 'ec-p384': 'EC P-384', 'rsa-2048': 'RSA 2048-bit (exponent 65537)' }[
					type as string
				],
			);
			expect(cert.signatureAlgorithm).toBe(
				{ 'ec-p256': 'ECDSA with SHA-256', 'ec-p384': 'ECDSA with SHA-384', 'rsa-2048': 'SHA-256 with RSA' }[
					type as string
				],
			);
			expect(cert.extensions.subjectAltNames).toEqual([
				'DNS: www.example.com',
				'DNS: example.com',
				'DNS: *.example.com',
				'IP: 192.0.2.10',
				'IP: 2001:db8::1',
				'Email: admin@example.com',
			]);
			expect(cert.extensions.keyUsage).toEqual(
				type.startsWith('rsa') ? ['Digital signature', 'Key encipherment'] : ['Digital signature'],
			);
			expect(cert.extensions.extendedKeyUsage).toEqual(['TLS server']);
			expect(cert.extensions.basicConstraints).toEqual({ ca: false, pathLength: undefined });
			expect(cert.extensions.subjectKeyId).toBe(cert.extensions.authorityKeyId);
			expect(cert.extensions.subjectKeyId).toMatch(/^([0-9A-F]{2}:){19}[0-9A-F]{2}$/);
			expect(cert.extensions.unknownCritical).toEqual([]);
			expect(cert.fingerprints.sha256).toBe(derFingerprint(der));
			expect(await checkSignature(cert.raw, cert.publicKey)).toBe('valid');

			// Node's OpenSSL agrees.
			const x509 = new X509Certificate(der);
			expect(x509.verify(x509.publicKey)).toBe(true);
			expect(x509.ca).toBe(false);
			expect(x509.checkHost('shop.example.com')).toBe('*.example.com');
			expect(x509.checkHost('example.com')).toBe('example.com');
			expect(x509.checkHost('example.org')).toBeUndefined();
			expect(x509.checkIP('2001:db8:0:0::1')).toBe('2001:db8:0:0::1');
			expect(x509.checkEmail('admin@example.com')).toBe('admin@example.com');
			expect(x509.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
			expect(x509.validFromDate.toISOString()).toBe('2026-03-01T12:34:56.000Z');
			// The certificate holds the generated public key.
			const spki = createPublicKey({ key: Buffer.from(keys.spki), format: 'der', type: 'spki' });
			expect(x509.publicKey.equals(spki)).toBe(true);
		},
	);

	it('makes CA certificates with a path length', async () => {
		const keys = await keysFor('ec-p256');
		const der = await createCertificate(
			keys,
			{
				subject: { CN: 'Example Root CA', O: 'Example' },
				altNames: [],
				...usageFor('ca', 'ec-p256'),
				pathLength: 1,
			},
			validityFor(3650),
		);
		const cert = decode(der).items[0] as Certificate;
		expect(cert.extensions.basicConstraints).toEqual({ ca: true, pathLength: 1 });
		expect(cert.extensions.keyUsage).toEqual(['Digital signature', 'Certificate signing', 'CRL signing']);
		expect(cert.extensions.extendedKeyUsage).toEqual([]);
		expect(cert.extensions.subjectAltNames).toEqual([]);
		const x509 = new X509Certificate(der);
		expect(x509.ca).toBe(true);
		expect(x509.checkIssued(x509)).toBe(true);
	});

	it('marks the alternative names critical when the subject is empty', async () => {
		const keys = await keysFor('ec-p256');
		const der = await createCertificate(
			keys,
			{ subject: {}, altNames: names('example.net'), ...usageFor('tls-server', 'ec-p256') },
			validityFor(30),
		);
		const tbs = child(parseDer(der), 0);
		const extensions = child(child(tbs, 7), 0).children;
		const san = extensions.find((e) => hex(child(e, 0).value) === '551d11')!;
		expect(hex(child(san, 1).value)).toBe('ff');
		expect((decode(der).items[0] as Certificate).subject).toEqual([]);
		expect(new X509Certificate(der).checkHost('example.net')).toBe('example.net');
	});

	it('uses a random positive serial number', async () => {
		const keys = await keysFor('ec-p256');
		const serials = new Set<string>();
		for (let i = 0; i < 3; i++) {
			const der = await createCertificate(keys, settings(), validityFor(1));
			serials.add((decode(der).items[0] as Certificate).serial);
		}
		expect(serials.size).toBe(3);
		for (let i = 0; i < 200; i++) {
			const serial = randomSerial();
			expect(serial).toHaveLength(16);
			expect(serial[0]).toBeGreaterThan(0);
			expect(serial[0]).toBeLessThan(0x80);
		}
	});

	it('switches to GeneralizedTime from 2050', async () => {
		const keys = await keysFor('ec-p256');
		const der = await createCertificate(
			keys,
			settings(),
			validityFor(36500, new Date('2026-01-01T00:00:00Z')),
		);
		const cert = decode(der).items[0] as Certificate;
		expect(cert.notAfter.toISOString()).toBe('2125-12-08T00:00:00.000Z');
		expect(new X509Certificate(der).validToDate.toISOString()).toBe('2125-12-08T00:00:00.000Z');
		expect(hex(encodeTime(new Date('2049-12-31T23:59:59Z')))).toBe(
			hex(new Uint8Array([0x17, 13, ...new TextEncoder().encode('491231235959Z')])),
		);
		expect(hex(encodeTime(new Date('2050-01-01T00:00:00Z')))).toBe(
			hex(new Uint8Array([0x18, 15, ...new TextEncoder().encode('20500101000000Z')])),
		);
		for (const iso of [
			'1999-07-04T01:02:03Z',
			'2049-12-31T23:59:59Z',
			'2050-01-01T00:00:00Z',
			'2125-01-01T00:00:00Z',
		]) {
			expect(readTime(parseDer(encodeTime(new Date(iso)))).toISOString()).toBe(new Date(iso).toISOString());
		}
	});
});

describe('certificate signing requests', () => {
	it.each(KEY_TYPES)('%s: the decoder reads the request and its signature checks out', async (type) => {
		const keys = await keysFor(type);
		const der = await createCsr(keys, settings({ ...usageFor('tls-both', type) }));
		const csr = decode(pem('CERTIFICATE REQUEST', der)).items[0] as CertificateRequest;
		expect(csr.type).toBe('csr');
		expect(csr.version).toBe(1);
		expect(formatName(csr.subject)).toBe('C=CH, ST=ZH, L=Zürich, O=Example Ltd, OU=Web, CN=www.example.com');
		expect(csr.extensions.subjectAltNames).toHaveLength(6);
		expect(csr.extensions.extendedKeyUsage).toEqual(['TLS server', 'TLS client']);
		expect(csr.extensions.basicConstraints).toEqual({ ca: false, pathLength: undefined });
		// No key identifiers: the CA adds those.
		expect(csr.extensions.subjectKeyId).toBeUndefined();
		expect(csr.hasChallengePassword).toBe(false);
		expect(csr.publicKey.spki).toEqual(keys.spki);
		expect(await checkSignature(csr.raw, csr.publicKey)).toBe('valid');
	});

	it('detects a changed request', async () => {
		const keys = await keysFor('ec-p256');
		const der = await createCsr(keys, settings());
		const csr = decode(der).items[0] as CertificateRequest;
		const tampered = { ...csr.raw, tbs: csr.raw.tbs.slice() };
		tampered.tbs[tampered.tbs.length - 1]! ^= 1;
		expect(await checkSignature(tampered, csr.publicKey)).toBe('invalid');
	});
});

describe('private keys', () => {
	it.each(KEY_TYPES)('%s: plain and encrypted PKCS#8 that OpenSSL reads', async (type) => {
		const keys = await keysFor(type);
		const plain = await privateKeyPem(keys.keys.privateKey);
		expect(plain).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
		const fromPlain = createPrivateKey(plain);
		const encrypted = await privateKeyPem(keys.keys.privateKey, { passphrase: 'pässwörd', iterations: 1000 });
		expect(encrypted).toMatch(/^-----BEGIN ENCRYPTED PRIVATE KEY-----\n/);
		expect(() => createPrivateKey({ key: encrypted, passphrase: 'wrong' })).toThrow();
		const fromEncrypted = createPrivateKey({ key: encrypted, passphrase: 'pässwörd' });
		expect(fromEncrypted.equals(fromPlain)).toBe(true);
		// And it is the private half of the certificate key.
		expect(createPublicKey(fromPlain).export({ type: 'spki', format: 'der' })).toEqual(
			Buffer.from(keys.spki),
		);
	});

	it('uses PBKDF2-HMAC-SHA256 with 600 000 iterations and AES-256-CBC by default', async () => {
		const keys = await keysFor('ec-p256');
		const text = await privateKeyPem(keys.keys.privateKey, { passphrase: 'secret' });
		const der = Uint8Array.from(atob(text.split('\n').slice(1, -2).join('')), (c) => c.charCodeAt(0));
		const params = child(child(parseDer(der), 0), 1);
		const kdf = child(child(params, 0), 1);
		expect(hex(child(kdf, 0).value)).toHaveLength(32);
		expect(parseInt(hex(child(kdf, 1).value), 16)).toBe(600_000);
		expect(hex(child(child(params, 1), 0).der)).toBe('060960864801650304012a');
		expect(createPrivateKey({ key: text, passphrase: 'secret' }).asymmetricKeyType).toBe('ec');
	});
});

describe('alternative names', () => {
	it.each([
		['example.com', 'DNS', 'example.com'],
		['DNS:Example.COM.', 'DNS', 'example.com'],
		['*.example.com', 'DNS', '*.example.com'],
		['bücher.example', 'DNS', 'xn--bcher-kva.example'],
		['localhost', 'DNS', 'localhost'],
		['_acme-challenge.example.com', 'DNS', '_acme-challenge.example.com'],
		['192.0.2.1', 'IP', '192.0.2.1'],
		['ip:10.0.0.1', 'IP', '10.0.0.1'],
		['2001:DB8:0:0:0:0:0:1', 'IP', '2001:db8::1'],
		['[::1]', 'IP', '::1'],
		['::', 'IP', '::'],
		['fe80::1:0:0:2', 'IP', 'fe80::1:0:0:2'],
		['::ffff:192.0.2.1', 'IP', '::ffff:c000:201'],
		['someone@bücher.example', 'Email', 'someone@xn--bcher-kva.example'],
		['email:ops@example.com', 'Email', 'ops@example.com'],
		['https://example.com/a b', 'URI', 'https://example.com/a%20b'],
		['URI:spiffe://cluster.local/ns/default/sa/web', 'URI', 'spiffe://cluster.local/ns/default/sa/web'],
	])('reads %s', (input, type, value) => {
		const name = parseAltName(input);
		expect(name).toMatchObject({ type, value });
	});

	it('encodes IP addresses as bytes', () => {
		expect(hex((parseAltName('192.0.2.1') as AltName).data)).toBe('c0000201');
		expect(hex((parseAltName('2001:db8::1') as AltName).data)).toBe('20010db8000000000000000000000001');
		expect(hex((parseAltName('::ffff:192.0.2.1') as AltName).data)).toBe('00000000000000000000ffffc0000201');
	});

	it.each([
		'1.2.3',
		'300.1.1.1',
		'IP:example.com',
		'01.2.3.4',
		'1::2::3',
		'1:2:3:4:5:6:7:8:9',
		'-bad.example',
		'bad-.example',
		'a..b',
		'exa%mple.com',
		'@example.com',
		'jörg@example.com',
		'x@*.example.com',
		`${'a'.repeat(64)}.com`,
	])('rejects %s', (input) => {
		expect(typeof parseAltName(input)).toBe('string');
	});

	it('splits lists and drops duplicates', () => {
		const { names: list, problems } = parseAltNames('a.example, b.example\nA.example;  ;1.2.3.4 nope..x');
		expect(list.map((n) => n.value)).toEqual(['a.example', 'b.example', '1.2.3.4']);
		expect(problems).toHaveLength(1);
	});

	it('falls back to the common name', () => {
		expect(namesWithCommonName([], 'www.example.com')).toMatchObject([
			{ type: 'DNS', value: 'www.example.com' },
		]);
		expect(namesWithCommonName([], '10.1.2.3')).toMatchObject([{ type: 'IP' }]);
		expect(namesWithCommonName([], 'Example Root CA')).toEqual([]);
		expect(namesWithCommonName([], undefined)).toEqual([]);
		const given = names('other.example');
		expect(namesWithCommonName(given, 'www.example.com')).toBe(given);
	});
});

describe('names and settings', () => {
	it('checks and cleans subject fields', () => {
		expect(checkSubject({ CN: '  a.example ', C: 'gb', O: '' })).toEqual({
			subject: { CN: 'a.example', C: 'GB' },
		});
		expect(checkSubject({ C: 'GBR' }).problem).toMatch(/two-letter/);
		expect(checkSubject({ CN: 'x'.repeat(65) }).problem).toMatch(/at most 64/);
		expect(checkSubject({ CN: '😀'.repeat(64) }).problem).toBeUndefined();
		expect(checkSubject({ emailAddress: 'not an email' }).problem).toMatch(/email/);
	});

	it('encodes the country as PrintableString, email as IA5String and the rest as UTF8String', () => {
		const name = parseDer(encodeName({ CN: 'Zoë', C: 'CH', emailAddress: 'a@b.example' }));
		const tags = name.children.map((rdn) => child(child(rdn, 0), 1).tag);
		expect(tags).toEqual([0x13, 0x0c, 0x16]);
	});

	it('encodes key usage bits like OpenSSL', () => {
		expect(hex(encodeKeyUsage(['digitalSignature']))).toBe('03020780');
		expect(hex(encodeKeyUsage(['digitalSignature', 'keyEncipherment']))).toBe('030205a0');
		expect(hex(encodeKeyUsage(['keyCertSign', 'cRLSign']))).toBe('03020106');
		expect(hex(encodeKeyUsage(['digitalSignature', 'keyCertSign', 'cRLSign']))).toBe('03020186');
		expect(hex(encodeKeyUsage(['keyAgreement']))).toBe('03020308');
	});

	it('suggests usages for each purpose', () => {
		expect(usageFor('tls-server', 'rsa-2048').keyUsage).toEqual(['digitalSignature', 'keyEncipherment']);
		expect(usageFor('tls-server', 'ec-p384').keyUsage).toEqual(['digitalSignature']);
		expect(usageFor('ca', 'ec-p256')).toEqual({
			keyUsage: ['digitalSignature', 'keyCertSign', 'cRLSign'],
			extendedKeyUsage: [],
			ca: true,
		});
		expect(usageFor('email', 'ec-p256').extendedKeyUsage).toEqual(['emailProtection']);
	});

	it('explains settings that do not fit together', () => {
		const ok = settings();
		expect(checkSettings(ok, 'ec-p256', true)).toEqual([]);
		expect(checkSettings({ ...ok, subject: {}, altNames: [] }, 'ec-p256', true)).toEqual([
			'Give a common name or at least one alternative name.',
		]);
		expect(checkSettings({ ...ok, keyUsage: ['keyEncipherment'] }, 'ec-p256', true)[0]).toMatch(/RSA/);
		expect(checkSettings({ ...ok, keyUsage: ['keyAgreement'] }, 'rsa-2048', true)[0]).toMatch(/ECDSA/);
		expect(checkSettings({ ...ok, keyUsage: ['keyCertSign'] }, 'ec-p256', true)[0]).toMatch(/CA/);
		expect(checkSettings({ ...ok, ca: true, keyUsage: ['digitalSignature'] }, 'ec-p256', true)[0]).toMatch(
			/certificate signing/,
		);
		expect(checkSettings({ ...ok, ...usageFor('ca', 'ec-p256'), pathLength: -1 }, 'ec-p256', true)).toEqual([
			'The path length must be a whole number from 0 to 100.',
		]);
	});

	it('derives file names from the common name', () => {
		expect(fileStem({ CN: '*.example.com' }, [])).toBe('wildcard.example.com');
		expect(fileStem({ CN: 'My Root CA' }, [])).toBe('My-Root-CA');
		expect(fileStem({}, names('api.example'))).toBe('api.example');
		expect(fileStem({ CN: '…' }, [])).toBe('certificate');
	});

	it('computes the key identifier from the public key bits', async () => {
		const keys = await keysFor('ec-p256');
		// For P-256, the BIT STRING holds the 65-byte uncompressed point at the end of the SPKI.
		const point = keys.spki.subarray(keys.spki.length - 65);
		const { sha1 } = await import('@noble/hashes/legacy.js');
		expect(hex(subjectKeyId(keys.spki))).toBe(hex(sha1(point)));
	});
});
