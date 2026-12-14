import { describe, expect, it } from 'vitest';
import {
	aesDecrypt,
	aesDecryptBlocks,
	aesEncrypt,
	aesEncryptBlocks,
	aesKey,
	allowedPermissions,
	ALL_PERMISSIONS,
	authenticate,
	Cipher,
	createR6,
	describeCipher,
	legacyOwnerEntry,
	legacyUserKey,
	pdfDocEncode,
	permissionValue,
	rc4,
	readPerms,
	saslPrep,
	securityParams,
	UnsupportedEncryptionError,
	type EncryptDict,
	type SecurityParams,
} from './pdf-crypt';

const hex = (text: string) => new Uint8Array(text.match(/../g)!.map((byte) => parseInt(byte, 16)));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const ascii = (text: string) => new TextEncoder().encode(text);

/** A predictable "random" source, so outputs can be compared. */
function counter(): (length: number) => Uint8Array {
	let n = 0;
	return (length) => new Uint8Array(length).map(() => n++ & 255);
}

describe('RC4', () => {
	it('matches the published test vectors', () => {
		expect(toHex(rc4(ascii('Key'), ascii('Plaintext')))).toBe('bbf316e8d940af0ad3');
		expect(toHex(rc4(ascii('Wiki'), ascii('pedia')))).toBe('1021bf0420');
		expect(toHex(rc4(ascii('Secret'), ascii('Attack at dawn')))).toBe('45a01f645fc35b383552544b9bf5');
	});

	it('is its own inverse', () => {
		const data = new Uint8Array(1000).map((_, i) => i * 7);
		expect(rc4(ascii('k'), rc4(ascii('k'), data))).toEqual(data);
	});
});

describe('AES through WebCrypto', () => {
	// NIST SP 800-38A F.2.1 (AES-128-CBC) and FIPS-197 C.3 (AES-256, one block).
	const key128 = hex('2b7e151628aed2a6abf7158809cf4f3c');
	const iv = hex('000102030405060708090a0b0c0d0e0f');
	const plain = hex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51');
	const cipher = hex('7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2');

	it('encrypts and decrypts whole blocks without padding', async () => {
		const key = await aesKey(key128);
		expect(await aesEncryptBlocks(key, iv, plain)).toEqual(cipher);
		expect(await aesDecryptBlocks(key, iv, cipher)).toEqual(plain);
		const key256 = await aesKey(hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'));
		const block = hex('00112233445566778899aabbccddeeff');
		const zero = new Uint8Array(16);
		expect(toHex(await aesEncryptBlocks(key256, zero, block))).toBe('8ea2b7ca516745bfeafc49904b496089');
		expect(await aesDecryptBlocks(key256, zero, hex('8ea2b7ca516745bfeafc49904b496089'))).toEqual(block);
	});

	it('reads PDF data (IV, then padded ciphertext) and tolerates damage', async () => {
		const key = await aesKey(key128);
		for (const length of [0, 1, 15, 16, 17, 100]) {
			const data = new Uint8Array(length).map((_, i) => i);
			const sealed = new Uint8Array([...iv, ...(await aesEncrypt(key, iv, data))]);
			expect(sealed.length).toBe(16 + (Math.floor(length / 16) + 1) * 16);
			expect(await aesDecrypt(key, sealed)).toEqual(data);
		}
		// Only an IV, or nothing: empty.
		expect((await aesDecrypt(key, iv)).length).toBe(0);
		expect((await aesDecrypt(key, new Uint8Array(0))).length).toBe(0);
		// Bad padding (the ciphertext of whole blocks, unpadded): kept as decrypted.
		expect(await aesDecrypt(key, new Uint8Array([...iv, ...cipher]))).toEqual(plain);
		// A partial last block is dropped.
		expect(await aesDecrypt(key, new Uint8Array([...iv, ...cipher, 1, 2, 3]))).toEqual(plain);
	});
});

describe('passwords', () => {
	it('prepares R6 passwords with SASLprep (RFC 4013 examples)', () => {
		expect(saslPrep('I­X')).toBe('IX');
		expect(saslPrep('user')).toBe('user');
		expect(saslPrep('ª')).toBe('a');
		expect(saslPrep('Ⅸ')).toBe('IX');
		expect(saslPrep('a b　c')).toBe('a b c');
		expect(saslPrep('café')).toBe('café');
	});

	it('encodes R2–R4 passwords in PDFDocEncoding', () => {
		expect(pdfDocEncode('café')).toEqual(new Uint8Array([0x63, 0x61, 0x66, 0xe9]));
		expect(pdfDocEncode('€•™ﬁ')).toEqual(new Uint8Array([0xa0, 0x80, 0x92, 0x93]));
		expect(pdfDocEncode('密码')).toBeNull();
	});
});

describe('permissions', () => {
	it('sets /P from what is allowed, with the reserved bits on', () => {
		expect(permissionValue([])).toBe(-3904);
		expect(permissionValue(ALL_PERMISSIONS)).toBe(-4);
		expect(permissionValue(['print'])).toBe(-3900);
		for (const permission of ALL_PERMISSIONS) {
			const allowed = permission === 'printHighQuality' ? ['print' as const, permission] : [permission];
			expect(allowedPermissions(permissionValue(allowed), 6).has(permission)).toBe(true);
		}
		expect([...allowedPermissions(permissionValue(ALL_PERMISSIONS), 6)].sort()).toEqual(
			[...ALL_PERMISSIONS].sort(),
		);
	});

	it('reads /P as viewers do', () => {
		// Comments include filling forms; editing includes page assembly; high-quality needs printing.
		expect(allowedPermissions(permissionValue(['annotate']), 4).has('fillForms')).toBe(true);
		expect(allowedPermissions(permissionValue(['modify']), 4).has('assemble')).toBe(true);
		expect(allowedPermissions(permissionValue(['printHighQuality']), 4).has('printHighQuality')).toBe(false);
		// Revision 2 has only four bits.
		expect([...allowedPermissions(-60, 2)].sort()).toEqual(['print', 'printHighQuality']);
		expect([...allowedPermissions(-44, 2)].sort()).toEqual([
			'accessibility',
			'copy',
			'print',
			'printHighQuality',
		]);
		expect(allowedPermissions(-64, 2).size).toBe(0);
	});
});

// Known answers from files qpdf encrypted (src/lib/fixtures, read with pikepdf): their
// /Encrypt entries and first /ID, and the file key qpdf derived from "user-pass". The owner
// password is "owner-pass".
const ID = hex('45fcef8747cac7c1516e37c1a2121f1b');
const KNOWN: { name: string; dict: EncryptDict; key: string; cipher: string }[] = [
	{
		name: 'R2 (RC4 40-bit)',
		dict: {
			V: 1,
			R: 2,
			Length: 40,
			P: -60,
			O: hex('daa74e60b5a510d520e7b9fa36d69497b5ce690aacd8ea4f7e4d595c5c4336e1'),
			U: hex('0bf45108ee9a01dc97a5481a0204dd4eafcf0eec6d82a8ddc3018dfc6c3e1913'),
		},
		key: '9bd5b25bbc',
		cipher: 'RC4 40-bit',
	},
	{
		name: 'R3 (RC4 128-bit)',
		dict: {
			V: 2,
			R: 3,
			Length: 128,
			P: -3132,
			O: hex('af55a6a05377090641ec64525aa6e5f0eaff3a8db90d65658bbbb0ba87327ecc'),
			U: hex('2d36c7b2907bfbd7faf1da9fcd0730fc0021446990b9e4114071a4d9104984c1'),
		},
		key: 'a1ee389c21b1d456ed22aca211546a26',
		cipher: 'RC4 128-bit',
	},
	{
		name: 'R4 (RC4 crypt filter, metadata not encrypted)',
		dict: {
			V: 4,
			R: 4,
			Length: 128,
			P: -3132,
			O: hex('af55a6a05377090641ec64525aa6e5f0eaff3a8db90d65658bbbb0ba87327ecc'),
			U: hex('2800f11bf66496001f58ea443825090e0021446990b9e4114071a4d9104984c1'),
			EncryptMetadata: false,
			CF: { StdCF: { CFM: 'V2', Length: 16 } },
			StmF: 'StdCF',
			StrF: 'StdCF',
		},
		key: '26b140b4d38e87a59d3403904b0d1881',
		cipher: 'RC4 128-bit',
	},
	{
		name: 'R4 (AES-128)',
		dict: {
			V: 4,
			R: 4,
			Length: 128,
			P: -3132,
			O: hex('af55a6a05377090641ec64525aa6e5f0eaff3a8db90d65658bbbb0ba87327ecc'),
			U: hex('2d36c7b2907bfbd7faf1da9fcd0730fc0021446990b9e4114071a4d9104984c1'),
			CF: { StdCF: { CFM: 'AESV2', Length: 16 } },
			StmF: 'StdCF',
			StrF: 'StdCF',
		},
		key: 'a1ee389c21b1d456ed22aca211546a26',
		cipher: 'AES-128',
	},
	{
		name: 'R5 (AES-256, deprecated)',
		dict: {
			V: 5,
			R: 5,
			Length: 256,
			P: -3132,
			O: hex(
				'e710c4d32e57e6ce44c800c31fce9b24e9a6a8fb342a450b9e4f986664a12bc117583c4f32cc08d1ad242181236a0749',
			),
			U: hex(
				'f57e3b130d62024c477025ff77178295a4c3d95f51ccd06c4af43f7d69baaea8c4aa5d6ed20ec1e7a834d8e248b2f413',
			),
			OE: hex('b60bea77f7d319ae0cc7c730eb5f588c5ff662a59ae9f4b9883f89fffc378aff'),
			UE: hex('cca1eb7d4db6cefa0612d18c55d079e7691ba8a87f45ef92182051055f1c7c03'),
			Perms: hex('de83a5f4af5b5fff8bb84064c60921e0'),
			CF: { StdCF: { CFM: 'AESV3', Length: 32 } },
			StmF: 'StdCF',
			StrF: 'StdCF',
		},
		key: '5748b47d3a5a5ebad6052ef263057b3280fb0aa3cea9355b2a956b18238b50b3',
		cipher: 'AES-256',
	},
	{
		name: 'R6 (AES-256)',
		dict: {
			V: 5,
			R: 6,
			Length: 256,
			P: -3132,
			O: hex(
				'b75ba3cb3c048befe638da40ff201ff1be55bad08e1791fe1a510cf966e7211638511456c367b9cf67564c1497bcef6a',
			),
			U: hex(
				'ac1d2fae50071e27d25155929b13d273ed892f2421bbe7c000931fd3c968d83f68d98f8b54b415739133f0f2a25564d9',
			),
			OE: hex('aa4f09283c85e96b4eec7740b1c797d0754a1ba20f22f15a051772eaf3477ad7'),
			UE: hex('730dc4b8f8d9c40f2ad9fa3be6026142276d2edf53fbd7802c5c5c224af586ff'),
			Perms: hex('25dccaca16a8a97e846ed4b148b6c428'),
			CF: { StdCF: { CFM: 'AESV3', Length: 32 } },
			StmF: 'StdCF',
			StrF: 'StdCF',
		},
		key: 'f5959edd49f34ad9b95e22a7c57c41c28fcb0062ade3ad58bfe7bc728002a5c3',
		cipher: 'AES-256',
	},
];

describe('authenticate', () => {
	for (const { name, dict, key, cipher } of KNOWN) {
		it(`derives qpdf's file key for ${name} from either password`, async () => {
			const params = securityParams({ Filter: 'Standard', ...dict }, ID);
			expect(describeCipher(params)).toBe(cipher);
			const user = await authenticate(params, 'user-pass');
			expect(user && { key: toHex(user.key), owner: user.owner }).toEqual({ key, owner: false });
			const owner = await authenticate(params, 'owner-pass');
			expect(owner && { key: toHex(owner.key), owner: owner.owner }).toEqual({ key, owner: true });
			expect(await authenticate(params, 'User-pass')).toBeNull();
			expect(await authenticate(params, '')).toBeNull();
			if (params.r >= 5)
				expect(await readPerms(params, user!.key)).toEqual({ p: -3132, encryptMetadata: true });
		});
	}

	it('needs the right ID for revisions 2–4', async () => {
		const params = securityParams({ Filter: 'Standard', ...KNOWN[1]!.dict }, new Uint8Array(16));
		expect(await authenticate(params, 'user-pass')).toBeNull();
	});
});

describe('creating R6 settings', () => {
	const options = {
		userPassword: 'open sesame',
		ownerPassword: 'owner',
		permissions: permissionValue(['print']),
		encryptMetadata: true,
	};

	it('accepts both passwords, seals the permissions and wraps one file key', async () => {
		const { params, key } = await createR6(options, ID);
		expect(params.o.length).toBe(48);
		expect(params.u.length).toBe(48);
		expect(params.oe!.length).toBe(32);
		expect(params.ue!.length).toBe(32);
		const user = await authenticate(params, 'open sesame');
		const owner = await authenticate(params, 'owner');
		expect(user).toEqual({ key, owner: false });
		expect(owner).toEqual({ key, owner: true });
		expect(await authenticate(params, 'open sesame ')).toBeNull();
		expect(await readPerms(params, key)).toEqual({ p: -3900, encryptMetadata: true });
	});

	it('uses the user password as the owner password when none is given', async () => {
		const { params } = await createR6({ ...options, ownerPassword: '' }, ID);
		expect((await authenticate(params, 'open sesame'))?.owner).toBe(true);
	});

	it('lets anyone open a file with an empty user password', async () => {
		const { params } = await createR6({ ...options, userPassword: '', encryptMetadata: false }, ID);
		expect((await authenticate(params, ''))?.owner).toBe(false);
		expect((await authenticate(params, 'owner'))?.owner).toBe(true);
		expect((await readPerms(params, (await authenticate(params, ''))!.key))?.encryptMetadata).toBe(false);
	});

	it('treats a password the same however its accents are composed (SASLprep)', async () => {
		const { params } = await createR6({ ...options, userPassword: 'café' }, ID);
		expect((await authenticate(params, 'café'))?.owner).toBe(false);
	});

	it('is deterministic for a given random source', async () => {
		const a = await createR6(options, ID, counter());
		const b = await createR6(options, ID, counter());
		expect(toHex(a.params.u)).toBe(toHex(b.params.u));
		expect(toHex(a.key)).toBe(toHex(b.key));
	});
});

describe('R2–R4 values', () => {
	it('builds /O and /U that authenticate', async () => {
		for (const r of [2, 3, 4]) {
			const base: SecurityParams = securityParams(
				{
					Filter: 'Standard',
					V: r === 2 ? 1 : r === 3 ? 2 : 4,
					R: r,
					Length: r === 2 ? 40 : 128,
					P: -3904,
					O: new Uint8Array(32),
					U: new Uint8Array(32),
					CF: { StdCF: { CFM: 'AESV2' } },
					StmF: 'StdCF',
					StrF: 'StdCF',
				},
				ID,
			);
			const o = legacyOwnerEntry(base, ascii('boss'), ascii('reader'));
			const { key, u } = legacyUserKey({ ...base, o }, ascii('reader'));
			const params = { ...base, o, u };
			expect(await authenticate(params, 'reader')).toEqual({ key, owner: false });
			expect(await authenticate(params, 'boss')).toEqual({ key, owner: true });
		}
	});
});

describe('Cipher', () => {
	it('derives per-object keys (algorithm 1) and round-trips every method', async () => {
		const params = securityParams({ Filter: 'Standard', ...KNOWN[3]!.dict }, ID);
		const cipher = new Cipher(params, hex(KNOWN[3]!.key));
		// MD5(key, 05 00 00, 00 00, "sAlT")
		expect(cipher.objectKey(5, 0, true).length).toBe(16);
		expect(toHex(cipher.objectKey(5, 0, true))).not.toBe(toHex(cipher.objectKey(5, 0, false)));
		expect(toHex(cipher.objectKey(5, 0, false))).not.toBe(toHex(cipher.objectKey(6, 0, false)));
		const data = ascii('BT /F1 12 Tf (Hello) Tj ET');
		for (const method of ['identity', 'rc4', 'aes-128', 'aes-256'] as const) {
			const sealed = await cipher.encrypt(method, data, 5, 0);
			if (method !== 'identity') expect(sealed).not.toEqual(data);
			expect(await cipher.decrypt(method, sealed, 5, 0)).toEqual(data);
			if (method === 'rc4' || method === 'aes-128')
				expect(await cipher.decrypt(method, sealed, 6, 0)).not.toEqual(data);
		}
		expect(cipher.method('StdCF')).toBe('aes-128');
		expect(cipher.method('Identity')).toBe('identity');
		expect(cipher.method('Unknown')).toBe('identity');
	});
});

describe('securityParams', () => {
	const r6 = KNOWN[5]!.dict;

	it('refuses certificate security and unknown handlers clearly', () => {
		expect(() => securityParams({ ...r6, Filter: 'Adobe.PubSec', SubFilter: 'adbe.pkcs7.s5' })).toThrow(
			/certificates/,
		);
		expect(() => securityParams({ ...r6, Filter: 'FOPN_foweb' })).toThrow(/FOPN_foweb/);
		expect(() => securityParams({ ...r6, Filter: 'Standard', V: 3, R: 3 })).toThrow(
			UnsupportedEncryptionError,
		);
		expect(() => securityParams({ ...r6, Filter: 'Standard', CF: { StdCF: { CFM: 'Magic' } } })).toThrow(
			/Magic/,
		);
		expect(() => securityParams({ ...r6, Filter: 'Standard', U: new Uint8Array(10) })).toThrow(/damaged/);
	});

	it('defaults crypt filters to /Identity and /EFF to /StmF', () => {
		const params = securityParams({ ...KNOWN[3]!.dict, Filter: 'Standard', StmF: undefined, EFF: undefined });
		expect(params.stmF).toBe('Identity');
		expect(params.eff).toBe('Identity');
		expect(params.strF).toBe('StdCF');
		// Lengths given in bytes, as Acrobat writes them in crypt filters.
		const bytes = securityParams({ ...KNOWN[3]!.dict, Filter: 'Standard', Length: undefined });
		expect(bytes.keyLength).toBe(16);
	});
});
