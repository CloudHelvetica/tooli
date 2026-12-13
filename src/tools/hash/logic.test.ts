import { describe, expect, it } from 'vitest';
import { ALGORITHMS, digestAll, matchDigest, parseDigest } from './logic';

function digests(...args: Parameters<typeof digestAll>): Record<string, string | null> {
	return Object.fromEntries(digestAll(...args).map((row) => [row.id, row.value]));
}

describe('hash', () => {
	it('returns one row per algorithm in display order', () => {
		expect(digestAll('').map((row) => row.label)).toEqual(ALGORITHMS.map((a) => a.label));
		expect(ALGORITHMS).toHaveLength(9);
	});

	it('matches known vectors for the empty string', () => {
		const d = digests('');
		expect(d.md5).toBe('d41d8cd98f00b204e9800998ecf8427e');
		expect(d.sha1).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
		expect(d.sha256).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
		expect(d.blake3).toBe('af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262');
	});

	it('matches known vectors for "abc"', () => {
		const d = digests('abc');
		expect(d.md5).toBe('900150983cd24fb0d6963f7d28e17f72');
		expect(d.sha1).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
		expect(d.sha256).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
		expect(d.sha384).toBe(
			'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
		);
		expect(d.sha512).toBe(
			'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
		);
		expect(d['sha3-256']).toBe('3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532');
		expect(d['sha3-512']).toBe(
			'b751850b1a57168a5693cd924b6b096e08f621827444f70d884f5d0240d2712e10e116e9192af3c91a7ec57647e3934057340b4cf408d5a56592f8274eec53f0',
		);
		expect(d.blake2b).toBe(
			'ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923',
		);
	});

	it('hashes text as UTF-8 and bytes identically', () => {
		const text = 'héllo 👋';
		expect(digestAll(text)).toEqual(digestAll(new TextEncoder().encode(text)));
	});

	it('supports base64 output', () => {
		expect(digests('', { encoding: 'base64' }).sha256).toBe('47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
		expect(digests('', { encoding: 'base64' }).md5).toBe('1B2M2Y8AsgTpgAmY7PhCfg==');
	});

	it('computes HMACs and disables algorithms without HMAC', () => {
		const d = digests('The quick brown fox jumps over the lazy dog', { hmacKey: 'key' });
		expect(d.md5).toBe('80070713463e7749b90c2dc24911e275');
		expect(d.sha1).toBe('de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9');
		expect(d.sha256).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
		expect(d.blake2b).toBeNull();
		expect(d.blake3).toBeNull();
	});

	it('treats an empty HMAC key as plain hashing', () => {
		expect(digestAll('abc', { hmacKey: '' })).toEqual(digestAll('abc'));
	});

	it('rejects an unknown encoding', () => {
		expect(() => digestAll('abc', { encoding: 'base32' as never })).toThrow(/Unknown output encoding/);
	});

	it('verifies an expected digest in hex or Base64 whatever the output encoding', () => {
		const hexRows = digestAll('abc');
		const b64Rows = digestAll('abc', { encoding: 'base64' });
		const sha256Hex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
		expect(matchDigest(sha256Hex, hexRows, 'hex')).toEqual(['SHA-256']);
		expect(matchDigest(sha256Hex.toUpperCase(), b64Rows, 'base64')).toEqual(['SHA-256']);
		expect(matchDigest(`0x${sha256Hex}`, hexRows, 'hex')).toEqual(['SHA-256']);
		expect(matchDigest('90:01:50:98:3c:d2:4f:b0:d6:96:3f:7d:28:e1:7f:72', hexRows, 'hex')).toEqual(['MD5']);
		expect(matchDigest('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=', hexRows, 'hex')).toEqual(['SHA-256']);
		expect(matchDigest('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0', hexRows, 'hex')).toEqual(['SHA-256']);
		expect(matchDigest('00'.repeat(32), hexRows, 'hex')).toEqual([]);
		expect(matchDigest('   ', hexRows, 'hex')).toEqual([]);
	});

	it('rejects an expected digest that is neither hex nor Base64', () => {
		expect(() => parseDigest('not a hash!')).toThrow(/not valid hex or Base64/);
	});
});
