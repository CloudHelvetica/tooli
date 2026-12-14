import { describe, expect, it } from 'vitest';
import { encode } from 'uqr';
import {
	accountLabel,
	base32Decode,
	base32Encode,
	buildOtpauth,
	DEFAULTS,
	formatCode,
	generateSecret,
	groupSecret,
	hotp,
	parseInput,
	parseMigration,
	parseOtpauth,
	qrPath,
	qrSvg,
	readQr,
	totp,
	type Algorithm,
} from './logic';

const ascii = (s: string) => new TextEncoder().encode(s);

describe('HOTP (RFC 4226 appendix D)', () => {
	const secret = ascii('12345678901234567890');
	const expected = [
		'755224',
		'287082',
		'359152',
		'969429',
		'338314',
		'254676',
		'287922',
		'162583',
		'399871',
		'520489',
	];

	it('matches every test value', () => {
		expect(expected.map((_, counter) => hotp(secret, counter))).toEqual(expected);
	});

	it('rejects bad counters and lengths', () => {
		expect(() => hotp(secret, -1)).toThrow('counter');
		expect(() => hotp(secret, 1.5)).toThrow('counter');
		expect(() => hotp(secret, 0, 'SHA1', 9)).toThrow('6, 7 or 8');
	});
});

describe('TOTP (RFC 6238 appendix B)', () => {
	// The RFC's seeds: the ASCII digits repeated to the hash's block-size key length.
	const seeds: Record<Algorithm, Uint8Array> = {
		SHA1: ascii('12345678901234567890'),
		SHA256: ascii('12345678901234567890123456789012'),
		SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
	};
	const table: [number, string, string, Record<Algorithm, string>][] = [
		[
			59,
			'1970-01-01 00:00:59',
			'0000000000000001',
			{ SHA1: '94287082', SHA256: '46119246', SHA512: '90693936' },
		],
		[
			1111111109,
			'2005-03-18 01:58:29',
			'00000000023523EC',
			{ SHA1: '07081804', SHA256: '68084774', SHA512: '25091201' },
		],
		[
			1111111111,
			'2005-03-18 01:58:31',
			'00000000023523ED',
			{ SHA1: '14050471', SHA256: '67062674', SHA512: '99943326' },
		],
		[
			1234567890,
			'2009-02-13 23:31:30',
			'000000000273EF07',
			{ SHA1: '89005924', SHA256: '91819424', SHA512: '93441116' },
		],
		[
			2000000000,
			'2033-05-18 03:33:20',
			'0000000003F940AA',
			{ SHA1: '69279037', SHA256: '90698825', SHA512: '38618901' },
		],
		[
			20000000000,
			'2603-10-11 11:33:20',
			'0000000027BC86AA',
			{ SHA1: '65353130', SHA256: '77737706', SHA512: '47863826' },
		],
	];

	it.each(table)('at %i s (%s UTC, step %s)', (seconds, utc, step, codes) => {
		expect(new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 19)).toBe(utc);
		for (const algorithm of ['SHA1', 'SHA256', 'SHA512'] as const) {
			const result = totp(seeds[algorithm], seconds * 1000, { algorithm, digits: 8, period: 30 });
			expect(result.code).toBe(codes[algorithm]);
			expect(result.step.toString(16).toUpperCase().padStart(16, '0')).toBe(step);
		}
	});

	it('counts down to the next code and supports 60-second periods', () => {
		const at = totp(seeds.SHA1, 59_000);
		expect(at).toMatchObject({ step: 1, remaining: 1 });
		expect(at.code).toBe('287082'); // the 6-digit form of 94287082
		expect(totp(seeds.SHA1, 59_000, { period: 60 })).toMatchObject({ step: 0, remaining: 1, code: '755224' });
		expect(totp(seeds.SHA1, 60_000, { period: 60 })).toMatchObject({ step: 1, remaining: 60 });
	});

	it('formats codes in two halves', () => {
		expect(formatCode('123456')).toBe('123 456');
		expect(formatCode('1234567')).toBe('123 4567');
		expect(formatCode('12345678')).toBe('1234 5678');
	});
});

describe('Base32 (RFC 4648 test vectors)', () => {
	const vectors: [string, string][] = [
		['', ''],
		['f', 'MY'],
		['fo', 'MZXQ'],
		['foo', 'MZXW6'],
		['foob', 'MZXW6YQ'],
		['fooba', 'MZXW6YTB'],
		['foobar', 'MZXW6YTBOI'],
	];

	it('encodes and decodes, with or without padding, in any case and with spaces', () => {
		for (const [plain, encoded] of vectors) {
			expect(base32Encode(ascii(plain))).toBe(encoded);
			if (!plain) continue;
			const padded = encoded.padEnd(Math.ceil(encoded.length / 8) * 8, '=');
			for (const variant of [encoded, padded, encoded.toLowerCase(), groupSecret(encoded)]) {
				expect(new TextDecoder().decode(base32Decode(variant))).toBe(plain);
			}
		}
	});

	it('explains typos', () => {
		expect(() => base32Decode('')).toThrow('Enter a secret');
		expect(() => base32Decode('JBSWY3DP0HPK3PXP')).toThrow('0 and 1 are usually O and I');
		expect(() => base32Decode('JBSWY3DP!')).toThrow('“!”');
		expect(() => base32Decode('JBSWY3DPE')).toThrow('wrong length');
	});

	it('generates 160-bit secrets', () => {
		expect(generateSecret((n) => new Uint8Array(n))).toBe('A'.repeat(32));
		const secret = generateSecret();
		expect(secret).toMatch(/^[A-Z2-7]{32}$/);
		expect(base32Decode(secret)).toHaveLength(20);
		expect(generateSecret()).not.toBe(secret);
	});
});

describe('otpauth links (Key URI format)', () => {
	it('reads the example links', () => {
		const google = parseOtpauth(
			'otpauth://totp/Example:alice@google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example',
		);
		expect(google).toMatchObject({
			type: 'totp',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			issuer: 'Example',
			account: 'alice@google.com',
		});
		expect(base32Encode(google.secret)).toBe('JBSWY3DPEHPK3PXP');
		const acme = parseOtpauth(
			'otpauth://totp/ACME%20Co:john.doe@email.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60',
		);
		expect(acme).toMatchObject({
			issuer: 'ACME Co',
			account: 'john.doe@email.com',
			algorithm: 'SHA256',
			digits: 8,
			period: 60,
		});
		const counter = parseOtpauth('otpauth://hotp/Bank?secret=GEZDGNBVGY3TQOJQ&counter=42');
		expect(counter).toMatchObject({ type: 'hotp', counter: 42, issuer: '', account: 'Bank' });
		expect(hotp(counter.secret, counter.counter)).toBe(hotp(ascii('1234567890'), 42));
	});

	it('explains what is wrong with a link', () => {
		expect(() => parseOtpauth('https://example.com')).toThrow('otpauth://');
		expect(() => parseOtpauth('otpauth://totp/x')).toThrow('no secret');
		expect(() => parseOtpauth('otpauth://yubi/x?secret=AAAA')).toThrow('only TOTP and HOTP');
		expect(() => parseOtpauth('otpauth://totp/x?secret=AAAA&algorithm=MD5')).toThrow('MD5');
		expect(() => parseOtpauth('otpauth://totp/x?secret=AAAA&digits=10')).toThrow('6, 7 or 8');
		expect(() => parseOtpauth('otpauth://hotp/x?secret=AAAA')).toThrow('no counter');
	});

	it('builds links that read back the same', () => {
		const account = {
			type: 'totp' as const,
			secret: ascii('12345678901234567890'),
			algorithm: 'SHA1' as const,
			digits: 6,
			period: 30,
			counter: 0,
			issuer: 'Tooli & Co',
			account: 'jane doe@example.com',
		};
		const link = buildOtpauth(account);
		expect(link).toBe(
			'otpauth://totp/Tooli%20%26%20Co:jane%20doe%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Tooli%20%26%20Co',
		);
		expect(parseOtpauth(link)).toEqual(account);
		const custom = { ...account, type: 'hotp' as const, algorithm: 'SHA512' as const, digits: 8, counter: 7 };
		expect(parseOtpauth(buildOtpauth(custom))).toEqual(custom);
		expect(buildOtpauth({ ...account, issuer: '', account: '' })).toMatch(/^otpauth:\/\/totp\/Account\?/);
	});

	it('reads secrets, links and exports as input', () => {
		expect(parseInput(' jbsw y3dp ehpk 3pxp ', DEFAULTS)).toEqual([
			{ ...DEFAULTS, secret: base32Decode('JBSWY3DPEHPK3PXP'), issuer: '', account: '' },
		]);
		expect(parseInput('otpauth://totp/A?secret=JBSWY3DPEHPK3PXP', DEFAULTS)[0]!.account).toBe('A');
		expect(() => parseInput('https://example.com/2fa', DEFAULTS)).toThrow('isn’t an otpauth');
		expect(accountLabel({ issuer: 'GitHub', account: 'jane' })).toBe('GitHub (jane)');
		expect(accountLabel({ issuer: '', account: 'jane' })).toBe('jane');
	});
});

describe('Google Authenticator export links', () => {
	/** Encode a protocol buffer message: [field, value] pairs. */
	function message(fields: [number, number | Uint8Array | string][]): Uint8Array {
		const out: number[] = [];
		const varint = (n: number) => {
			while (n >= 0x80) {
				out.push((n & 0x7f) | 0x80);
				n = Math.floor(n / 128);
			}
			out.push(n);
		};
		for (const [field, value] of fields) {
			if (typeof value === 'number') {
				varint(field * 8);
				varint(value);
			} else {
				const bytes = typeof value === 'string' ? ascii(value) : value;
				varint(field * 8 + 2);
				varint(bytes.length);
				out.push(...bytes);
			}
		}
		return Uint8Array.from(out);
	}

	it('reads every account', () => {
		const secret = ascii('12345678901234567890');
		const payload = message([
			[
				1,
				message([
					[1, secret],
					[2, 'GitHub:jane'],
					[3, 'GitHub'],
					[4, 1],
					[5, 1],
					[6, 2],
				]),
			],
			[
				1,
				message([
					[1, ascii('abcdefghij')],
					[2, 'Bank'],
					[4, 3],
					[5, 2],
					[6, 1],
					[7, 300],
				]),
			],
			[2, 1],
			[3, 1],
		]);
		const data = encodeURIComponent(btoa(String.fromCharCode(...payload)));
		const accounts = parseMigration(`otpauth-migration://offline?data=${data}`);
		expect(accounts).toEqual([
			{
				type: 'totp',
				secret,
				algorithm: 'SHA1',
				digits: 6,
				period: 30,
				counter: 0,
				issuer: 'GitHub',
				account: 'jane',
			},
			{
				type: 'hotp',
				secret: ascii('abcdefghij'),
				algorithm: 'SHA512',
				digits: 8,
				period: 30,
				counter: 300,
				issuer: '',
				account: 'Bank',
			},
		]);
		expect(totp(accounts[0]!.secret, 59_000).code).toBe('287082');
	});

	it('reports damaged or empty exports', () => {
		expect(() => parseMigration('otpauth-migration://offline?data=')).toThrow('no data');
		expect(() => parseMigration('otpauth-migration://offline?data=%2F%2F%2F%2F')).toThrow('damaged');
		expect(() => parseMigration(`otpauth-migration://offline?data=${btoa('\u0010\u0001')}`)).toThrow(
			'no accounts',
		);
	});
});

describe('QR codes', () => {
	/** Draw a QR code as RGBA pixels, `scale` pixels per module, optionally light on dark. */
	function rasterise(text: string, scale = 4, inverted = false) {
		const { data, size } = encode(text, { ecc: 'M', border: 4 });
		const width = size * scale;
		const rgba = new Uint8ClampedArray(width * width * 4);
		for (let y = 0; y < width; y++) {
			for (let x = 0; x < width; x++) {
				const dark = data[Math.floor(y / scale)]![Math.floor(x / scale)] !== inverted;
				rgba.fill(dark ? 0 : 255, (y * width + x) * 4, (y * width + x) * 4 + 3);
				rgba[(y * width + x) * 4 + 3] = 255;
			}
		}
		return { rgba, width };
	}

	it('reads an otpauth QR code, dark on light and light on dark', () => {
		const link = 'otpauth://totp/Example:alice@google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example';
		for (const inverted of [false, true]) {
			const { rgba, width } = rasterise(link, 4, inverted);
			const read = readQr(rgba, width, width);
			expect(read).toBe(link);
			expect(parseOtpauth(read!).issuer).toBe('Example');
		}
	});

	it('finds nothing in an image without a QR code', () => {
		expect(readQr(new Uint8ClampedArray(64 * 64 * 4).fill(255), 64, 64)).toBeNull();
	});

	it('draws QR codes that read back', () => {
		const link = buildOtpauth({
			...DEFAULTS,
			secret: base32Decode(generateSecret()),
			issuer: 'Tooli',
			account: 'me@example.com',
		});
		const { path, size } = qrPath(link);
		expect(path).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
		const svg = qrSvg(link);
		expect(svg).toContain(`viewBox="0 0 ${size} ${size}"`);
		const { rgba, width } = rasterise(link);
		expect(readQr(rgba, width, width)).toBe(link);
	});
});
