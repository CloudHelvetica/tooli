import { describe, expect, it } from 'vitest';
import { ED25519_ENCRYPTED, ED25519_PLAIN, RSA_ENCRYPTED, RSA_PLAIN } from './fixtures';
import {
	fingerprint,
	generateSshKey,
	parsePublicKeyLine,
	privateKeyFile,
	publicKeyLine,
	randomart,
	readPrivateKeyFile,
	sshFileNames,
	sshKeyFromJwk,
	type SshKey,
} from './ssh';

const FIXTURES = { ED25519_ENCRYPTED, ED25519_PLAIN, RSA_ENCRYPTED, RSA_PLAIN };

/** Split SSH wire strings. */
function strings(bytes: Uint8Array): Uint8Array[] {
	const out: Uint8Array[] = [];
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	for (let at = 0; at < bytes.length;) {
		const length = view.getUint32(at);
		out.push(bytes.subarray(at + 4, at + 4 + length));
		at += 4 + length;
	}
	return out;
}

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
const big = (bytes: Uint8Array) =>
	BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') || '0'}`);
const unbig = (value: bigint) => {
	const hex = value.toString(16);
	return Uint8Array.from((hex.length % 2 ? `0${hex}` : hex).match(/../g)!, (b) => parseInt(b, 16));
};

/**
 * Prove that a key's private fields belong to its public blob: rebuild a Web Crypto key from the
 * private fields alone, sign, and verify with the public blob.
 */
async function signsForItsPublicKey(key: SshKey): Promise<boolean> {
	const message = new TextEncoder().encode('proof');
	const fields = strings(key.privateFields);
	const pub = strings(key.publicBlob);
	if (key.algorithm === 'ssh-ed25519') {
		const seed = fields[1]!.subarray(0, 32);
		const pkcs8 = new Uint8Array([
			0x30,
			0x2e,
			0x02,
			0x01,
			0x00,
			0x30,
			0x05,
			0x06,
			0x03,
			0x2b,
			0x65,
			0x70,
			0x04,
			0x22,
			0x04,
			0x20,
			...seed,
		]);
		const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, ['sign']);
		const publicKey = await crypto.subtle.importKey('raw', pub[1]! as BufferSource, 'Ed25519', false, [
			'verify',
		]);
		const signature = await crypto.subtle.sign('Ed25519', privateKey, message);
		return crypto.subtle.verify('Ed25519', publicKey, signature, message);
	}
	const [n, e, d, iqmp, p, q] = fields.map(big) as bigint[];
	const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
	const privateKey = await crypto.subtle.importKey(
		'jwk',
		{
			kty: 'RSA',
			n: b64url(unbig(n!)),
			e: b64url(unbig(e!)),
			d: b64url(unbig(d!)),
			p: b64url(unbig(p!)),
			q: b64url(unbig(q!)),
			dp: b64url(unbig(d! % (p! - 1n))),
			dq: b64url(unbig(d! % (q! - 1n))),
			qi: b64url(unbig(iqmp!)),
		},
		algorithm,
		false,
		['sign'],
	);
	const publicKey = await crypto.subtle.importKey(
		'jwk',
		{ kty: 'RSA', e: b64url(unbig(big(pub[1]!))), n: b64url(unbig(big(pub[2]!))) },
		algorithm,
		false,
		['verify'],
	);
	const signature = await crypto.subtle.sign(algorithm, privateKey, message);
	return crypto.subtle.verify(algorithm, publicKey, signature, message);
}

describe('keys made by ssh-keygen', () => {
	it.each(Object.entries(FIXTURES))('%s: reads it and writes it back byte for byte', async (_, fixture) => {
		const parsed = await readPrivateKeyFile(fixture.privateKey, fixture.passphrase);
		expect(parsed.cipher).toBe(fixture.passphrase ? 'aes256-ctr' : 'none');
		const again = await privateKeyFile(parsed.key, {
			passphrase: fixture.passphrase,
			salt: parsed.salt,
			rounds: parsed.rounds,
			checkint: parsed.checkint,
		});
		expect(again).toBe(fixture.privateKey);
	});

	it.each(Object.entries(FIXTURES))(
		'%s: public key line, fingerprint and randomart match ssh-keygen',
		async (_, fixture) => {
			const { key } = await readPrivateKeyFile(fixture.privateKey, fixture.passphrase);
			expect(publicKeyLine(key)).toBe(fixture.publicKey);
			expect(fingerprint(key.publicBlob)).toBe(fixture.fingerprint);
			expect(randomart(key)).toBe(fixture.randomart);
			expect(await signsForItsPublicKey(key)).toBe(true);
		},
	);

	it('knows the key sizes', async () => {
		expect((await readPrivateKeyFile(RSA_ENCRYPTED.privateKey, RSA_ENCRYPTED.passphrase)).key.bits).toBe(
			2048,
		);
		expect((await readPrivateKeyFile(RSA_PLAIN.privateKey)).key.bits).toBe(1024);
		expect((await readPrivateKeyFile(ED25519_PLAIN.privateKey)).key.bits).toBe(256);
	});

	it('uses the rounds and passphrase as given', async () => {
		const parsed = await readPrivateKeyFile(RSA_ENCRYPTED.privateKey, 'pässwörd ✓');
		expect(parsed.rounds).toBe(4);
		expect(parsed.salt).toHaveLength(16);
		await expect(readPrivateKeyFile(RSA_ENCRYPTED.privateKey, 'passwörd ✓')).rejects.toThrow(
			'Wrong passphrase.',
		);
		await expect(readPrivateKeyFile(ED25519_ENCRYPTED.privateKey)).rejects.toThrow(
			'protected by a passphrase',
		);
	});
});

describe('new keys', () => {
	it('makes Ed25519 keys that survive a round trip, with and without a passphrase', async () => {
		const key = await generateSshKey('ed25519', 'me@example');
		expect(key.algorithm).toBe('ssh-ed25519');
		expect(key.bits).toBe(256);
		expect(await signsForItsPublicKey(key)).toBe(true);
		for (const passphrase of ['', 'a passphrase', 'ünïcödé 🔑']) {
			const file = await privateKeyFile(key, { passphrase, rounds: 2 });
			expect(file).toMatch(
				/^-----BEGIN OPENSSH PRIVATE KEY-----\n([A-Za-z0-9+/=]{1,70}\n)+-----END OPENSSH PRIVATE KEY-----\n$/,
			);
			const parsed = await readPrivateKeyFile(file, passphrase);
			expect(parsed.key).toEqual(key);
			expect(parsed.cipher).toBe(passphrase ? 'aes256-ctr' : 'none');
			expect(parsed.kdf).toBe(passphrase ? 'bcrypt' : 'none');
			if (passphrase) {
				expect(parsed.rounds).toBe(2);
				await expect(readPrivateKeyFile(file, `${passphrase}!`)).rejects.toThrow('Wrong passphrase.');
			}
		}
	});

	it('makes RSA keys in OpenSSH field order', async () => {
		const key = await generateSshKey('rsa-2048', 'rsa key');
		expect(key.algorithm).toBe('ssh-rsa');
		expect(key.bits).toBe(2048);
		const [type, e, n] = strings(key.publicBlob);
		expect(new TextDecoder().decode(type)).toBe('ssh-rsa');
		expect(big(e!)).toBe(65537n);
		// The modulus is an mpint: a leading zero byte because its top bit is set.
		expect(n).toHaveLength(257);
		expect(n![0]).toBe(0);
		const [n2, e2, d, iqmp, p, q] = strings(key.privateFields).map(big) as bigint[];
		expect(n2).toBe(big(n!));
		expect(e2).toBe(65537n);
		expect(p! * q!).toBe(n2);
		expect((iqmp! * q!) % p!).toBe(1n);
		// d inverts e modulo lcm(p − 1, q − 1), whichever of the usual two forms the browser picks.
		const lcm = ((p! - 1n) * (q! - 1n)) / gcd(p! - 1n, q! - 1n);
		expect((e2! * d! - 1n) % lcm).toBe(0n);
		expect(await signsForItsPublicKey(key)).toBe(true);
		const parsed = await readPrivateKeyFile(await privateKeyFile(key, { passphrase: 'x', rounds: 1 }), 'x');
		expect(parsed.key).toEqual(key);
	});

	it('pads the secret part to the cipher block size', async () => {
		const key = await generateSshKey('ed25519', '');
		for (const comment of ['', 'a', 'ab', 'abc', 'abcdefghijklmnop']) {
			for (const passphrase of ['', 'p']) {
				const file = await privateKeyFile({ ...key, comment }, { passphrase, rounds: 1 });
				const parsed = await readPrivateKeyFile(file, passphrase);
				expect(parsed.key.comment).toBe(comment);
			}
		}
	});

	it('refuses keys it cannot write', () => {
		expect(() => sshKeyFromJwk({ kty: 'EC', crv: 'P-256' }, '')).toThrow('Only Ed25519 and RSA');
		expect(() => sshKeyFromJwk({ kty: 'OKP', crv: 'Ed25519', d: 'AAAA', x: 'AAAA' }, '')).toThrow(
			'wrong size',
		);
	});
});

function gcd(a: bigint, b: bigint): bigint {
	return b === 0n ? a : gcd(b, a % b);
}

describe('public key lines', () => {
	it('writes and reads them', () => {
		const parsed = parsePublicKeyLine(ED25519_ENCRYPTED.publicKey);
		expect(parsed.algorithm).toBe('ssh-ed25519');
		expect(parsed.comment).toBe('alice@laptop');
		expect(publicKeyLine({ ...parsed, comment: '' })).toBe(
			ED25519_ENCRYPTED.publicKey.replace(' alice@laptop', ''),
		);
		expect(publicKeyLine({ ...parsed, comment: ' two\nlines ' })).toMatch(/ two lines$/);
		expect(parsePublicKeyLine(RSA_PLAIN.publicKey).comment).toBe('');
	});

	it('rejects lines that are not keys', () => {
		expect(() => parsePublicKeyLine('hello')).toThrow('not an SSH public key');
		expect(() => parsePublicKeyLine(ED25519_PLAIN.publicKey.replace('ssh-ed25519', 'ssh-rsa'))).toThrow(
			'does not match',
		);
	});

	it('names files like ssh-keygen', () => {
		expect(sshFileNames({ algorithm: 'ssh-ed25519' })).toEqual({
			privateName: 'id_ed25519',
			publicName: 'id_ed25519.pub',
		});
		expect(sshFileNames({ algorithm: 'ssh-rsa' }).publicName).toBe('id_rsa.pub');
	});
});

describe('reading private key files', () => {
	it('rejects other files and damage', async () => {
		await expect(readPrivateKeyFile('hello')).rejects.toThrow('not an OpenSSH private key');
		const damaged = ED25519_PLAIN.privateKey.replace(/\n(.)/, (_, c: string) => `\n${c === 'A' ? 'B' : 'A'}`);
		await expect(readPrivateKeyFile(damaged)).rejects.toThrow();
	});
});
