import { createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SAMPLE_JWT, SAMPLE_SECRET } from './logic';
import { usesSecret, verifyJwt } from './verify';

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function hmacToken(alg: string, secret: string | Buffer, header: Record<string, unknown> = {}): string {
	const input = `${b64url({ alg, typ: 'JWT', ...header })}.${b64url({ sub: 'user-1', exp: 4102444800 })}`;
	const hash = `sha${alg.slice(2)}`;
	return `${input}.${createHmac(hash, secret).update(input).digest('base64url')}`;
}

function signedToken(alg: string, privateKey: KeyObject, header: Record<string, unknown> = {}): string {
	const input = `${b64url({ alg, ...header })}.${b64url({ sub: 'user-1' })}`;
	const bits = alg.slice(2);
	const hash = alg.startsWith('Ed') ? null : `sha${bits}`;
	const options = alg.startsWith('PS')
		? { key: privateKey, padding: 6 /* RSA_PKCS1_PSS_PADDING */, saltLength: Number(bits) / 8 }
		: alg.startsWith('ES')
			? { key: privateKey, dsaEncoding: 'ieee-p1363' as const }
			: privateKey;
	return `${input}.${sign(hash, Buffer.from(input), options).toString('base64url')}`;
}

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
const p521 = generateKeyPairSync('ec', { namedCurve: 'P-521' });
const ed = generateKeyPairSync('ed25519');

const pem = (key: KeyObject, type: 'spki' | 'pkcs1' | 'pkcs8' | 'sec1' = 'spki') =>
	String(key.export({ format: 'pem', type } as Parameters<KeyObject['export']>[0]));
const jwk = (key: KeyObject, extra: Record<string, unknown> = {}) =>
	JSON.stringify({ ...key.export({ format: 'jwk' }), ...extra });

describe('verifyJwt: HMAC', () => {
	it('verifies the sample token with its secret', async () => {
		expect(await verifyJwt(SAMPLE_JWT, SAMPLE_SECRET)).toEqual({
			status: 'valid',
			message: 'Signature verified with the secret.',
		});
		expect((await verifyJwt(SAMPLE_JWT, 'wrong-secret')).status).toBe('invalid');
	});

	it('warns about secrets shorter than the hash', async () => {
		expect(await verifyJwt(hmacToken('HS256', 'short'), 'short')).toEqual({
			status: 'valid',
			message: 'Signature verified with the secret.',
			warning: 'The secret is only 40 bits; HS256 should use at least 256.',
		});
	});

	it.each(['HS256', 'HS384', 'HS512'])('verifies %s with UTF-8 and base64 secrets', async (alg) => {
		const secret = 'a-long-enough-secret-for-hmac-signing-with-sha-512-that-is-64-bytes!';
		expect((await verifyJwt(hmacToken(alg, secret), secret)).status).toBe('valid');
		const raw = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
		const token = hmacToken(alg, raw);
		expect((await verifyJwt(token, raw.toString('base64'), 'base64')).status).toBe('valid');
		expect((await verifyJwt(token, raw.toString('base64url'), 'base64')).status).toBe('valid');
		expect((await verifyJwt(token, raw.toString('base64'), 'utf8')).status).toBe('invalid');
	});

	it('ignores a trailing line break copied with the secret, and takes oct JWKs', async () => {
		const token = hmacToken('HS256', 'secret-value-that-is-32-bytes-ok');
		expect((await verifyJwt(token, 'secret-value-that-is-32-bytes-ok\n')).status).toBe('valid');
		const key = JSON.stringify({
			kty: 'oct',
			k: Buffer.from('secret-value-that-is-32-bytes-ok').toString('base64url'),
		});
		expect(await verifyJwt(token, key)).toMatchObject({
			status: 'valid',
			message: 'Signature verified with the JWK.',
		});
	});

	it('refuses public keys as HMAC secrets (key confusion)', async () => {
		const result = await verifyJwt(hmacToken('HS256', pem(rsa.publicKey)), pem(rsa.publicKey));
		expect(result.status).toBe('error');
		expect(result.message).toMatch(/known way to forge tokens/);
	});

	it('explains bad base64 secrets', async () => {
		const result = await verifyJwt(hmacToken('HS256', 'x'), 'not base64!', 'base64');
		expect(result).toMatchObject({ status: 'error', message: expect.stringMatching(/not valid base64/) });
	});
});

describe('verifyJwt: public keys', () => {
	it.each(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512'])(
		'verifies %s with PEM, PKCS#1 and JWK keys',
		async (alg) => {
			const token = signedToken(alg, rsa.privateKey);
			expect((await verifyJwt(token, pem(rsa.publicKey))).status).toBe('valid');
			expect((await verifyJwt(token, pem(rsa.publicKey, 'pkcs1'))).status).toBe('valid');
			expect((await verifyJwt(token, jwk(rsa.publicKey))).status).toBe('valid');
			expect((await verifyJwt(token, pem(otherRsa.publicKey))).status).toBe('invalid');
		},
	);

	it.each([
		['ES256', p256],
		['ES384', p384],
		['ES512', p521],
	] as const)('verifies %s', async (alg, pair) => {
		const token = signedToken(alg, pair.privateKey);
		expect((await verifyJwt(token, pem(pair.publicKey))).status).toBe('valid');
		expect((await verifyJwt(token, jwk(pair.publicKey))).status).toBe('valid');
	});

	it('verifies EdDSA with Ed25519 keys', async () => {
		const token = signedToken('EdDSA', ed.privateKey);
		expect((await verifyJwt(token, pem(ed.publicKey))).status).toBe('valid');
		expect((await verifyJwt(token, jwk(ed.publicKey))).status).toBe('valid');
		const tampered = token.replace(/\.([^.]+)\./, `.${b64url({ sub: 'admin' })}.`);
		expect((await verifyJwt(tampered, pem(ed.publicKey))).status).toBe('invalid');
	});

	it('picks the key from a JWKS by kid', async () => {
		const token = signedToken('RS256', rsa.privateKey, { kid: 'b' });
		const set = (keys: unknown[]) => JSON.stringify({ keys });
		const a = { ...otherRsa.publicKey.export({ format: 'jwk' }), kid: 'a' };
		const b = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'b' };
		expect(await verifyJwt(token, set([a, b]))).toMatchObject({
			status: 'valid',
			message: 'Signature verified with the key with kid “b” from the key set.',
		});
		expect(await verifyJwt(token, set([a]))).toMatchObject({
			status: 'error',
			message: 'No key in the set has the token\'s kid "b".',
		});
		// Without a kid every key is tried.
		const noKid = signedToken('RS256', rsa.privateKey);
		expect((await verifyJwt(noKid, set([a, b]))).status).toBe('valid');
		expect((await verifyJwt(noKid, set([a]))).status).toBe('invalid');
	});

	it('uses the public half of a pasted private key, with a warning', async () => {
		for (const [alg, pair, types] of [
			['RS256', rsa, ['pkcs8', 'pkcs1']],
			['ES256', p256, ['pkcs8', 'sec1']],
			['EdDSA', ed, ['pkcs8']],
		] as const) {
			const token = signedToken(alg, pair.privateKey);
			for (const type of types) {
				const result = await verifyJwt(token, pem(pair.privateKey, type));
				expect(result, `${alg} ${type}`).toMatchObject({
					status: 'valid',
					warning: expect.stringMatching(/private key/),
				});
			}
		}
		const privateJwk = jwk(p256.privateKey);
		expect((await verifyJwt(signedToken('ES256', p256.privateKey), privateJwk)).status).toBe('valid');
	});

	it('explains keys that do not fit the algorithm', async () => {
		const es256 = signedToken('ES256', p256.privateKey);
		expect(await verifyJwt(es256, pem(p384.publicKey))).toMatchObject({
			status: 'error',
			message: 'This is a P-384 key, but ES256 needs P-256.',
		});
		expect(await verifyJwt(es256, pem(rsa.publicKey))).toMatchObject({
			status: 'error',
			message: 'This is an RSA key, but ES256 needs an EC key.',
		});
		expect(await verifyJwt(es256, jwk(p256.publicKey, { alg: 'ES384' }))).toMatchObject({
			status: 'error',
			message: 'The key is for ES384, but the token says ES256.',
		});
		expect(await verifyJwt(es256, 'hello')).toMatchObject({
			status: 'error',
			message: expect.stringMatching(/Paste the public key/),
		});
	});

	it('rejects ECDSA signatures of the wrong size', async () => {
		const token = signedToken('ES256', p256.privateKey).replace(/\.[^.]+$/, '.AAAA');
		expect(await verifyJwt(token, pem(p256.publicKey))).toMatchObject({
			status: 'invalid',
			message: 'The signature is 3 bytes, but ES256 signatures are 64 bytes.',
		});
	});
});

describe('verifyJwt: special cases', () => {
	it('never trusts alg none', async () => {
		const token = `${b64url({ alg: 'none' })}.${b64url({ sub: 'admin' })}.`;
		expect((await verifyJwt(token, 'anything')).status).toBe('invalid');
	});

	it('reports unsupported algorithms and missing keys', async () => {
		const es256k = `${b64url({ alg: 'ES256K' })}.${b64url({})}.c2ln`;
		expect(await verifyJwt(es256k, 'x')).toMatchObject({
			status: 'unsupported',
			message: expect.stringMatching(/secp256k1/),
		});
		expect(await verifyJwt(`${b64url({ alg: 'XYZ' })}.${b64url({})}.c2ln`, 'x')).toMatchObject({
			status: 'unsupported',
		});
		expect(await verifyJwt(SAMPLE_JWT, '   ')).toMatchObject({
			status: 'error',
			message: 'Enter the secret to verify the signature.',
		});
		expect(await verifyJwt(signedToken('RS256', rsa.privateKey), '')).toMatchObject({
			message: 'Enter the public key to verify the signature.',
		});
		expect(await verifyJwt('not a token', 'x')).toMatchObject({ status: 'error' });
	});

	it('knows which algorithms take a secret', () => {
		expect(usesSecret('HS256')).toBe(true);
		expect(usesSecret('RS256')).toBe(false);
		expect(usesSecret(undefined)).toBe(false);
	});
});
