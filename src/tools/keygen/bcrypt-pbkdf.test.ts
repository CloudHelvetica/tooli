import { describe, expect, it } from 'vitest';
import { bcryptPbkdf, Blowfish } from './bcrypt-pbkdf';

const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const text = (value: string) => new TextEncoder().encode(value);

describe('Blowfish', () => {
	// Eric Young's Blowfish test vectors (key, plaintext, ciphertext).
	it.each([
		['0000000000000000', '0000000000000000', '4ef997456198dd78'],
		['ffffffffffffffff', 'ffffffffffffffff', '51866fd5b85ecb8a'],
		['3000000000000000', '1000000000000001', '7d856f9a613063f2'],
		['0123456789abcdef', '1111111111111111', '61f9c3802281b096'],
		['fedcba9876543210', '0123456789abcdef', '0aceab0fc6a0a28d'],
		['7ca110454a1a6e57', '01a1d6d039776742', '59c68245eb05282b'],
	])('encrypts with key %s', (key, plain, cipher) => {
		const block = new DataView(hex(plain).buffer);
		const [l, r] = new Blowfish(hex(key)).encrypt(block.getUint32(0), block.getUint32(4));
		expect(l.toString(16).padStart(8, '0') + r.toString(16).padStart(8, '0')).toBe(cipher);
	});

	it('starts from the hexadecimal digits of pi', () => {
		const { state } = new Blowfish();
		// First and last P-array words, first and last S-box words (from the Blowfish paper's tables).
		expect([state[0], state[1], state[17], state[18], state[1041]]).toEqual([
			0x243f6a88, 0x85a308d3, 0x8979fb1b, 0xd1310ba6, 0x3ac372e6,
		]);
	});
});

describe('bcryptPbkdf', () => {
	// Expected keys from the Python bcrypt package (bcrypt.kdf), which wraps OpenBSD's code. The first
	// is also OpenBSD's own regression vector.
	it.each([
		[
			text('password'),
			text('salt'),
			4,
			32,
			'5bbf0cc293587f1c3635555c27796598d47e579071bf427e9d8fbe842aba34d9',
		],
		[
			text('password'),
			text('salt'),
			16,
			48,
			'c339d704ec235f27690d3f12167c05a55bf86d572f270adbf9fe04c379da5f8c7942a939245dbb39ebe26fc2bd19b88b',
		],
		[
			text('correct horse battery staple'),
			hex('000102030405060708090a0b0c0d0e0f'),
			16,
			48,
			'800e37c007983f658e60a0bb3d6d9da43b1adf37371d89ce9a5506d6ed3efcf91f79d8b9d7617ea8f98bf45c362a3153',
		],
		[
			hex('00ff20756e69636f646520c3a9'),
			hex('01010101010101010101010101010101'),
			1,
			33,
			'f5aa0ec5b51f3610ef1e6c0b73a9cfd82e946d38de8fb8eaececf290e4587675a4',
		],
		[
			text('x'),
			text('y'),
			2,
			64,
			'0fc379fe3c0b202a61b085393de56af56160c931722aba3da81b41782403b8d10cad7b667c198ac219a9b721b4f4b47a767126f73351849b1c3c79032711fef2',
		],
		[
			text('long'.repeat(30)),
			hex('6465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80818283'),
			3,
			7,
			'78b17635da9e86',
		],
		[text('p'), text('s'.repeat(16)), 8, 1, '56'],
		[
			text('password'),
			text('salt'),
			1,
			100,
			'7aec9b2bf4a38f911480690869a4c2eee52b463a28a0d00b60c49da5da058bb3492eddacde724d0dbf0c02b9aa4f44776a2ae0b64e5f8a371252940aa24cd82ecb8a6b398507592f7baa806190b65a6e7b3ad95a2bd17609b2bb1e2f0d1cce212935d8af',
		],
	])('derives the reference key %#', async (pass, salt, rounds, length, key) => {
		expect(toHex(await bcryptPbkdf(pass, salt, rounds, length))).toBe(key);
	});

	it('reports progress after every hash and finishes at 1', async () => {
		const seen: number[] = [];
		await bcryptPbkdf(text('pass'), text('salt'), 3, 48, { onProgress: (done) => void seen.push(done) });
		expect(seen).toHaveLength(6);
		expect(seen.at(-1)).toBe(1);
		expect([...seen].sort((a, b) => a - b)).toEqual(seen);
	});

	it('refuses what OpenSSH refuses', async () => {
		await expect(bcryptPbkdf(new Uint8Array(), text('salt'), 16, 48)).rejects.toThrow(RangeError);
		await expect(bcryptPbkdf(text('pass'), new Uint8Array(), 16, 48)).rejects.toThrow(RangeError);
		await expect(bcryptPbkdf(text('pass'), text('salt'), 0, 48)).rejects.toThrow(RangeError);
		await expect(bcryptPbkdf(text('pass'), text('salt'), 16, 0)).rejects.toThrow(RangeError);
	});
});
