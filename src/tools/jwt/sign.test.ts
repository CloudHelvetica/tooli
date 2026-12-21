import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeJwt, SAMPLE_JWT, SAMPLE_SECRET } from './logic';
import { setClaim, signJwt } from './sign';
import { verifyJwt } from './verify';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
const p521 = generateKeyPairSync('ec', { namedCurve: 'P-521' });
const ed = generateKeyPairSync('ed25519');

const pem = (key: KeyObject, type: 'spki' | 'pkcs1' | 'pkcs8' | 'sec1') =>
	String(key.export({ format: 'pem', type } as Parameters<KeyObject['export']>[0]));
const jwk = (key: KeyObject, extra = {}) => JSON.stringify({ ...key.export({ format: 'jwk' }), ...extra });
const header = (alg: string) => JSON.stringify({ alg, typ: 'JWT' });

describe('signJwt', () => {
	it('gives the same token back for unchanged claims', async () => {
		const { header, payload } = decodeJwt(SAMPLE_JWT);
		const token = await signJwt(
			JSON.stringify(header, null, 2),
			JSON.stringify(payload, null, 2),
			SAMPLE_SECRET,
		);
		expect(token).toBe(SAMPLE_JWT);
	});

	it.each(['HS256', 'HS384', 'HS512'])('signs %s with text, base64 and JWK secrets', async (alg) => {
		const token = await signJwt(header(alg), '{"a":1}', 'my secret');
		expect((await verifyJwt(token, 'my secret')).status).toBe('valid');
		const base64 = Buffer.from('my secret').toString('base64');
		expect(await signJwt(header(alg), '{"a":1}', base64, 'base64')).toBe(token);
		const key = JSON.stringify({ kty: 'oct', k: Buffer.from('my secret').toString('base64url') });
		expect(await signJwt(header(alg), '{"a":1}', key)).toBe(token);
	});

	it.each([
		['RS256', rsa, 'pkcs1'],
		['PS384', rsa, 'pkcs8'],
		['ES256', p256, 'sec1'],
		['ES384', p384, 'pkcs8'],
		['ES512', p521, 'sec1'],
		['EdDSA', ed, 'pkcs8'],
	] as const)('signs %s with PEM and JWK private keys', async (alg, pair, type) => {
		const publicPem = pem(pair.publicKey, 'spki');
		for (const key of [
			pem(pair.privateKey, type),
			pem(pair.privateKey, 'pkcs8'),
			jwk(pair.privateKey, { use: 'sig', key_ops: ['verify'] }),
		]) {
			const token = await signJwt(header(alg), '{"sub":"x"}', key);
			expect((await verifyJwt(token, publicPem)).status).toBe('valid');
		}
	});

	it('keeps large numbers and spaces in strings as typed', async () => {
		const token = await signJwt('{"alg":"none"}', '{ "id": 12345678901234567890, "n": "a \\" b" }', '');
		expect(token.endsWith('.')).toBe(true);
		expect(Buffer.from(token.split('.')[1]!, 'base64url').toString()).toBe(
			'{"id":12345678901234567890,"n":"a \\" b"}',
		);
	});

	it('explains what is wrong', async () => {
		await expect(signJwt('{', '{}', 'x')).rejects.toThrow(/header is not valid JSON/);
		await expect(signJwt(header('HS256'), '[1]', 'x')).rejects.toThrow(/payload must be a JSON object/);
		await expect(signJwt('{}', '{}', 'x')).rejects.toThrow(/needs an "alg"/);
		await expect(signJwt(header('toString'), '{}', 'x')).rejects.toThrow(/Can't sign with/);
		await expect(signJwt(header('HS256'), '{}', '')).rejects.toThrow(/Enter the secret/);
		await expect(signJwt(header('RS256'), '{}', '')).rejects.toThrow(/Enter the private key/);
		await expect(signJwt(header('RS256'), '{}', pem(rsa.publicKey, 'spki'))).rejects.toThrow(
			/needs a private key/,
		);
		await expect(signJwt(header('RS256'), '{}', jwk(rsa.publicKey))).rejects.toThrow(/needs a private key/);
		await expect(signJwt(header('ES256'), '{}', pem(p384.privateKey, 'pkcs8'))).rejects.toThrow(/P-384/);
		await expect(signJwt(header('ES256'), '{}', jwk(rsa.privateKey))).rejects.toThrow(/kty “RSA”/);
		await expect(signJwt(header('HS256'), '{}', pem(rsa.privateKey, 'pkcs8'))).rejects.toThrow(/PEM/);
	});
});

describe('setClaim', () => {
	it('adds, replaces and removes claims', () => {
		expect(JSON.parse(setClaim('{"a":1}', 'exp', 5))).toEqual({ a: 1, exp: 5 });
		expect(JSON.parse(setClaim('{"a":1,"exp":2}', 'exp', undefined))).toEqual({ a: 1 });
		expect(setClaim('', 'a', 1)).toBe('{\n  "a": 1\n}');
	});
});
