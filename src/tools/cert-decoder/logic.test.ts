import { describe, expect, it } from 'vitest';
import { base64ToBytes } from '~/lib/asn1';
import { CSR, ED25519_CERT, LEAF_DER_BASE64, PKCS7_CHAIN, RSA_PSS_CERT, SAMPLE_CHAIN } from './fixtures';
import {
	checkSignature,
	commonName,
	decode,
	formatName,
	issuedBy,
	validity,
	type Certificate,
	type CertificateRequest,
} from './logic';

const chain = () => decode(SAMPLE_CHAIN).items as Certificate[];

describe('certificate decoder', () => {
	it('decodes every certificate in a chain', () => {
		const [leaf, intermediate, root] = chain();
		expect(chain()).toHaveLength(3);
		expect(formatName(leaf!.subject)).toBe('C=CH, ST=Zürich, O=Tooli Example, CN=example.com');
		expect(formatName(leaf!.issuer)).toBe('C=CH, O=Tooli Example, CN=Tooli Example Intermediate CA');
		expect(commonName(root!.subject)).toBe('Tooli Example Root CA');
		expect(intermediate!.publicKey.description).toBe('RSA 2048-bit (exponent 65537)');
	});

	it('reads the leaf certificate like OpenSSL does', () => {
		const leaf = chain()[0]!;
		expect(leaf).toMatchObject({
			version: 3,
			serial: '0A:1B:2C:3D:4E:5F',
			signatureAlgorithm: 'SHA-256 with RSA',
			selfIssued: false,
		});
		expect(leaf.publicKey).toMatchObject({
			algorithm: 'EC',
			curve: 'P-256',
			bits: 256,
			description: 'EC P-256',
		});
		expect(leaf.fingerprints).toEqual({
			sha256:
				'25:89:87:4A:57:00:90:A1:D0:41:AF:57:43:22:53:1A:39:87:A2:B2:D2:29:35:42:50:4C:2C:26:02:19:53:97',
			sha1: '1E:DF:23:EF:E5:89:02:CC:9C:9A:77:BD:9E:51:6B:AE:6D:CA:40:1F',
		});
		expect(leaf.notBefore.toISOString()).toBe('2026-12-13T14:17:41.000Z');
		expect(leaf.notAfter.toISOString()).toBe('2122-10-11T14:17:41.000Z');
		expect(leaf.extensions).toEqual({
			subjectAltNames: [
				'DNS: example.com',
				'DNS: www.example.com',
				'IP: 192.0.2.10',
				'IP: 2001:db8::1',
				'Email: admin@example.com',
			],
			keyUsage: ['Digital signature'],
			extendedKeyUsage: ['TLS server', 'TLS client'],
			basicConstraints: { ca: false, pathLength: undefined },
			subjectKeyId: '3A:B1:41:6C:1D:79:C3:DB:2B:1A:EB:94:B6:74:CB:C7:23:B4:51:79',
			authorityKeyId: '25:A7:EF:A7:45:88:D8:60:61:B9:8C:23:72:72:9D:9D:55:2B:85:1F',
			ocsp: ['http://ocsp.example.com'],
			caIssuers: ['http://ca.example.com/int.crt'],
			crl: ['http://crl.example.com/int.crl'],
			policies: ['Domain Validated (DV) (2.23.140.1.2.1)'],
			unknownCritical: [],
		});
	});

	it('reads CA certificates', () => {
		const [, intermediate, root] = chain();
		expect(intermediate!.extensions.basicConstraints).toEqual({ ca: true, pathLength: 0 });
		expect(intermediate!.extensions.keyUsage).toEqual(['Certificate signing', 'CRL signing']);
		expect(root).toMatchObject({ selfIssued: true, signatureAlgorithm: 'ECDSA with SHA-384' });
		expect(root!.publicKey.description).toBe('EC P-384');
	});

	it('links the chain and checks each signature', async () => {
		const [leaf, intermediate, root] = chain();
		expect(issuedBy(leaf!, intermediate!)).toBe(true);
		expect(issuedBy(intermediate!, root!)).toBe(true);
		expect(issuedBy(leaf!, root!)).toBe(false);
		expect(await checkSignature(leaf!.raw, intermediate!.publicKey)).toBe('valid');
		expect(await checkSignature(intermediate!.raw, root!.publicKey)).toBe('valid');
		expect(await checkSignature(root!.raw, root!.publicKey)).toBe('valid');
		expect(await checkSignature(leaf!.raw, root!.publicKey)).toBe('unsupported'); // RSA signature, EC key
		const tampered = { ...intermediate!.raw, tbs: intermediate!.raw.tbs.slice() };
		tampered.tbs[tampered.tbs.length - 5]! ^= 1;
		expect(await checkSignature(tampered, root!.publicKey)).toBe('invalid');
	});

	it('reads Ed25519 and RSA-PSS certificates and checks their signatures', async () => {
		const [ed] = decode(ED25519_CERT).items as Certificate[];
		expect(ed!.publicKey.description).toBe('Ed25519');
		expect(ed!.signatureAlgorithm).toBe('Ed25519');
		expect(await checkSignature(ed!.raw, ed!.publicKey)).toBe('valid');
		const [pss] = decode(RSA_PSS_CERT).items as Certificate[];
		expect(pss!.signatureAlgorithm).toBe('RSA-PSS');
		expect(pss!.publicKey.bits).toBe(3072);
		expect(await checkSignature(pss!.raw, pss!.publicKey)).toBe('valid');
	});

	it('decodes certificate signing requests', async () => {
		const [csr] = decode(CSR).items as CertificateRequest[];
		expect(csr).toMatchObject({ type: 'csr', version: 1, hasChallengePassword: false });
		expect(formatName(csr!.subject)).toBe('C=US, O=Example Inc, CN=api.example.com');
		expect(csr!.publicKey.description).toBe('RSA 2048-bit (exponent 65537)');
		expect(csr!.extensions.subjectAltNames).toEqual(['DNS: api.example.com', 'DNS: *.api.example.com']);
		expect(csr!.extensions.keyUsage).toEqual(['Digital signature', 'Key encipherment']);
		expect(await checkSignature(csr!.raw, csr!.publicKey)).toBe('valid');
	});

	it('accepts DER bytes, bare base64 and PKCS#7 bundles', () => {
		const der = base64ToBytes(LEAF_DER_BASE64);
		const fromDer = decode(der).items[0] as Certificate;
		expect(fromDer.serial).toBe('0A:1B:2C:3D:4E:5F');
		expect((decode(LEAF_DER_BASE64).items[0] as Certificate).serial).toBe('0A:1B:2C:3D:4E:5F');
		expect(decode(new TextEncoder().encode(SAMPLE_CHAIN)).items).toHaveLength(3);
		const bundle = decode(PKCS7_CHAIN).items as Certificate[];
		expect(bundle.map((c) => commonName(c.subject))).toEqual([
			'example.com',
			'Tooli Example Intermediate CA',
			'Tooli Example Root CA',
		]);
	});

	it('skips private keys and explains bad input', () => {
		const withKey = `-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIDy\n-----END PRIVATE KEY-----\n${ED25519_CERT}`;
		const result = decode(withKey);
		expect(result.items).toHaveLength(1);
		expect(result.notes).toEqual(['Skipped a private key. Never share private keys.']);
		expect(decode('   ')).toEqual({ items: [], notes: [] });
		expect(() => decode('hello world')).toThrow(/Paste a PEM certificate/);
		expect(() => decode('-----BEGIN CERTIFICATE-----\nMIIB')).toThrow(/no matching END/);
		expect(() => decode('-----BEGIN CERTIFICATE-----\nMIIBAAAA\n-----END CERTIFICATE-----')).toThrow(
			/Block 1 \(CERTIFICATE\)/,
		);
		expect(() => decode('AgEF')).toThrow(/Paste a PEM certificate/);
		expect(() => decode('MAMCAQU=')).toThrow(/not a certificate/);
	});

	it('reports validity relative to now', () => {
		const cert = { notBefore: new Date('2024-01-01T00:00:00Z'), notAfter: new Date('2025-01-01T00:00:00Z') };
		const at = (iso: string) => validity(cert, Date.parse(iso));
		expect(at('2023-12-25T00:00:00Z')).toEqual({
			status: 'not-yet-valid',
			text: 'Not valid yet — starts in 7 days',
		});
		expect(at('2024-06-01T00:00:00Z')).toEqual({ status: 'valid', text: 'Valid — expires in 214 days' });
		expect(at('2024-12-20T00:00:00Z')).toEqual({ status: 'expiring', text: 'Valid — expires in 12 days' });
		expect(at('2024-12-31T22:00:00Z')).toEqual({ status: 'expiring', text: 'Valid — expires in 2 hours' });
		expect(at('2025-03-01T00:00:00Z')).toEqual({ status: 'expired', text: 'Expired 59 days ago' });
	});
});
