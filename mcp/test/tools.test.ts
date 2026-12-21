import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import * as tooli from '../src/index';
import { photoJpeg, samplePdf, tempDir } from './fixtures';

const tmp = tempDir();
afterAll(() => tmp.cleanup());

describe('hash', () => {
	it('computes standard test vectors', () => {
		const { digests } = tooli.hash({ text: 'abc', algorithms: ['md5', 'sha256'] });
		expect(digests).toEqual({
			md5: '900150983cd24fb0d6963f7d28e17f72',
			sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
		});
	});

	it('computes HMACs and finds a matching digest', () => {
		const result = tooli.hash({
			text: 'The quick brown fox jumps over the lazy dog',
			hmacKey: 'key',
			expected: 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
		});
		expect(result.hmac).toBe(true);
		expect(result.matches).toEqual(['sha256']);
		expect(result.digests.blake3).toBeNull();
	});

	it('hashes files and Base64 bytes identically', () => {
		const path = tmp.write('abc.txt', 'abc');
		const fromFile = tooli.hash({ path, algorithms: ['sha1'] });
		const fromBase64 = tooli.hash({ base64: 'YWJj', algorithms: ['sha1'] });
		expect(fromFile.digests).toEqual(fromBase64.digests);
		expect(fromFile.bytes).toBe(3);
	});

	it('rejects ambiguous input and unknown algorithms', () => {
		expect(() => tooli.hash({ text: 'a', base64: 'YQ==' })).toThrow(/exactly one/);
		expect(() => tooli.hash({ text: 'a', algorithms: ['crc32'] })).toThrow(/Unknown algorithm "crc32"/);
		expect(() => tooli.hash({ path: tmp.path('missing.bin') })).toThrow(/No such file/);
	});
});

describe('transcode', () => {
	it('round-trips every scheme', () => {
		const sample = 'Grüße & <tags> "quotes" a+b/c?d=1 \n ✨';
		for (const scheme of tooli.SCHEMES) {
			const encoded = tooli.transcode(sample, scheme, 'encode');
			expect(tooli.transcode(encoded, scheme, 'decode'), scheme).toBe(sample);
		}
	});

	it('matches well-known encodings', () => {
		expect(tooli.transcode('hello', 'base64', 'encode')).toBe('aGVsbG8=');
		expect(tooli.transcode('a b&c', 'url-component', 'encode')).toBe('a%20b%26c');
		expect(tooli.transcode('<a>', 'html', 'encode')).toBe('&lt;a&gt;');
		expect(() => tooli.transcode('%E0%A4%A', 'url-component', 'decode')).toThrow(/malformed/);
	});
});

describe('jwtDecode', () => {
	it('decodes claims without claiming to verify', () => {
		const token =
			'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ilpvw6sgRXhhbXBsZSDinKgiLCJhZG1pbiI6dHJ1ZSwiaWF0IjoxNTE2MjM5MDIyLCJuYmYiOjE1MTYyMzkwMjIsImV4cCI6NDEwMjQ0NDgwMH0.0LapryKtgVCuvnul0TjBACxCFbjz0DnNRJdMrnQP-oc';
		const result = tooli.jwtDecode(`Bearer ${token}`, new Date('2025-01-01T00:00:00Z'));
		expect(result.algorithm).toBe('HS256');
		expect(result.payload.sub).toBe('1234567890');
		expect(result.issuedAt).toBe('2018-01-18T01:30:22.000Z');
		expect(result.expires).toBe('2100-01-01T00:00:00.000Z');
		expect(result.status).toBe('valid');
		expect(result.signatureVerified).toBe(false);
	});
});

describe('jwtVerify', () => {
	const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');
	const body = (alg: string) =>
		`${b64url(JSON.stringify({ alg, typ: 'JWT' }))}.${b64url(JSON.stringify({ sub: 'agent', exp: 4102444800 }))}`;

	it('verifies an HMAC signature and rejects the wrong secret', async () => {
		const unsigned = body('HS256');
		const token = `${unsigned}.${createHmac('sha256', 'top secret').update(unsigned).digest('base64url')}`;
		const good = await tooli.jwtVerify(token, 'top secret');
		expect(good.signature).toBe('valid');
		expect(good.token?.payload.sub).toBe('agent');
		expect((await tooli.jwtVerify(token, 'wrong')).signature).toBe('invalid');
	});

	it('verifies an Ed25519 signature with a PEM public key', async () => {
		const { publicKey, privateKey } = generateKeyPairSync('ed25519');
		const unsigned = body('EdDSA');
		const token = `${unsigned}.${sign(null, Buffer.from(unsigned), privateKey).toString('base64url')}`;
		const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
		expect((await tooli.jwtVerify(token, pem)).signature).toBe('valid');
	});

	it('never accepts alg none', async () => {
		expect((await tooli.jwtVerify(`${body('none')}.`, 'anything')).signature).toBe('invalid');
	});
});

describe('generators', () => {
	it('makes well-formed ids', () => {
		const [uuid] = tooli.generateIds({ type: 'uuid-v4' });
		expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		const ulids = tooli.generateIds({ type: 'ulid', count: 5 });
		expect([...ulids].sort()).toEqual(ulids);
		expect(new Set(ulids).size).toBe(5);
	});

	it('makes passwords with every selected class', () => {
		const { passwords, entropyBits, strength } = tooli.generatePasswords({ length: 32, count: 3 });
		expect(passwords).toHaveLength(3);
		for (const password of passwords) {
			expect(password).toHaveLength(32);
			expect(password).toMatch(/[a-z]/);
			expect(password).toMatch(/[A-Z]/);
			expect(password).toMatch(/\d/);
		}
		expect(entropyBits).toBeGreaterThan(190);
		expect(strength).toBe('Very strong');
		expect(() => tooli.generatePasswords({ length: 2 })).toThrow(/between 4 and 128/);
	});
});

describe('cron', () => {
	it('explains and schedules in UTC', () => {
		const result = tooli.cron('0 9 * * 1-5', { from: '2024-01-05T10:00:00Z', count: 3 });
		expect(result.description).toBe('At 09:00, Monday through Friday');
		expect(result.timeZone).toBe('UTC');
		expect(result.nextRuns).toEqual([
			'2024-01-08T09:00:00.000Z',
			'2024-01-09T09:00:00.000Z',
			'2024-01-10T09:00:00.000Z',
		]);
	});

	it('expands macros and reports bad fields', () => {
		expect(tooli.cron('@daily', { from: '2024-01-01T12:00:00Z', count: 1 }).expression).toBe('0 0 * * *');
		expect(() => tooli.cron('61 * * * *')).toThrow(/Minute/);
	});
});

describe('subnet', () => {
	it('describes and splits a network', () => {
		const result = tooli.subnet('192.168.1.10/24', { splitPrefix: 26 });
		expect(result.cidr).toBe('192.168.1.0/24');
		expect(result.details['Broadcast address']).toBe('192.168.1.255');
		expect(result.details['Usable hosts']).toBe('254');
		expect(result.split!.subnets.map((s) => s.cidr)).toEqual([
			'192.168.1.0/26',
			'192.168.1.64/26',
			'192.168.1.128/26',
			'192.168.1.192/26',
		]);
	});

	it('accepts a dotted mask', () => {
		expect(tooli.subnet('10.1.2.3', { mask: '255.255.252.0' }).cidr).toBe('10.1.0.0/22');
	});
});

describe('regex', () => {
	it('returns matches, groups and replacements', () => {
		const result = tooli.regex({
			pattern: '(?<year>\\d{4})-(\\d{2})',
			text: 'from 2024-05 to 2025-01',
			replacement: '$2/$<year>',
		});
		expect(result.count).toBe(2);
		expect(result.matches[0]).toEqual({
			index: 5,
			end: 12,
			value: '2024-05',
			groups: ['2024', '05'],
			named: { year: '2024' },
		});
		expect(result.replaced).toBe('from 05/2024 to 01/2025');
	});

	it('stops catastrophic backtracking instead of hanging', () => {
		const started = Date.now();
		expect(() => tooli.regex({ pattern: '(a+)+$', text: `${'a'.repeat(40)}!` })).toThrow(/stopped/);
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	it('reports invalid patterns', () => {
		expect(() => tooli.regex({ pattern: '(', text: 'x' })).toThrow();
	});
});

describe('data formats', () => {
	it('formats JSON and locates errors', () => {
		const result = tooli.formatJsonText('{"b":1,"a":[1,2]}', { sortKeys: true, indent: 'min' });
		expect(result.output).toBe('{"a":[1,2],"b":1}');
		expect(result.depth).toBe(2);
		expect(() => tooli.formatJsonText('{\n  "a": 1,\n}')).toThrow(/line 3/);
	});

	it('converts between formats through JSON', () => {
		expect(tooli.convertData('name: Ada\nlangs: [en, fr]\n', 'yaml', 'json')).toBe(
			'{\n  "name": "Ada",\n  "langs": [\n    "en",\n    "fr"\n  ]\n}',
		);
		expect(tooli.convertData('[{"a":"1","b":"x,y"}]', 'json', 'csv')).toBe('a,b\n1,"x,y"');
		expect(tooli.convertData('a;b\n1;2\n', 'csv', 'yaml', { delimiter: ';' })).toBe('- a: "1"\n  b: "2"\n');
		expect(JSON.parse(tooli.convertData('<r id="7"><n>Ada</n></r>', 'xml', 'json'))).toEqual({
			r: { n: 'Ada', '@_id': '7' },
		});
		expect(() => tooli.convertData('{oops', 'json', 'yaml')).toThrow(/Invalid JSON/);
	});
});

describe('time and numbers', () => {
	it('converts timestamps of any unit', () => {
		const now = new Date('2023-11-17T23:00:00Z');
		expect(tooli.timestamp('1700000000', { now }).iso).toBe('2023-11-14T22:13:20.000Z');
		const ns = tooli.timestamp('1700000000123456789', { now, timeZone: 'Europe/Zurich' });
		expect(ns.detected).toBe('Unix nanoseconds');
		expect(ns.unixMilliseconds).toBe('1700000000123');
		expect(ns.local).toContain('November 14, 2023');
		expect(ns.relative).toBe('3 days ago');
		expect(() => tooli.timestamp('1700000000', { timeZone: 'Mars/Olympus' })).toThrow(
			/not a known time zone/,
		);
	});

	it('converts bases exactly, beyond 2^53', () => {
		expect(tooli.numberBase('0xff', 16)).toEqual({ 2: '11111111', 8: '377', 10: '255', 16: 'ff' });
		expect(tooli.numberBase('18446744073709551615', 10, [16])).toEqual({ 16: 'ffffffffffffffff' });
		expect(() => tooli.numberBase('12', 2)).toThrow(/not a valid digit/);
	});
});

describe('text, colour, HTTP, URLs and QR codes', () => {
	it('converts case and counts text', () => {
		expect(tooli.convertCase('hello big world', 'camel')).toEqual({ camel: 'helloBigWorld' });
		expect(Object.keys(tooli.convertCase('x'))).toEqual(tooli.CASE_IDS);
		const stats = tooli.textStats('One 👍🏽. Two!');
		expect(stats.characters).toBe(11);
		expect(stats.sentences).toBe(2);
	});

	it('converts colours and checks contrast', () => {
		const result = tooli.color('#5b5bd6', '#fff');
		expect(result.rgb).toBe('rgb(91 91 214)');
		expect(result.contrast.black!.ratio).toBeGreaterThan(3);
		expect(tooli.color('#000').contrast.white).toEqual({ ratio: 21, aa: true, aaLarge: true, aaa: true });
	});

	it('looks up HTTP statuses and parses URLs', () => {
		expect(tooli.httpStatus('418')[0]!.name).toBe("I'm a teapot");
		expect(tooli.httpStatus('5xx').every((s) => s.class === '5xx Server error')).toBe(true);
		const url = tooli.parseUrl('example.com:8080/a%20b?q=caf%C3%A9&x');
		expect(url.schemeAssumed).toBe(true);
		expect(url.pathSegments).toEqual(['a b']);
		expect(url.query).toEqual([
			{ key: 'q', value: 'café' },
			{ key: 'x', value: '' },
		]);
	});

	it('writes QR codes to new files only', () => {
		const path = tmp.path('qr.svg');
		const result = tooli.qrCode('https://tooli.tools', { outputPath: path });
		expect(readFileSync(path, 'utf8')).toBe(result.svg);
		expect(result.svg.startsWith('<svg')).toBe(true);
		expect(() => tooli.qrCode('again', { outputPath: path })).toThrow(/already exists/);
	});
});

describe('file tools', () => {
	it('detects file types and mismatched names', () => {
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
		const result = tooli.detectFileType({ base64: png, name: 'photo.jpg' });
		expect(result.type!.mime).toBe('image/png');
		expect(result.extensionMatches).toBe(false);
		expect(result.warning!.level).toBe('info');

		const elf = tmp.write(
			'invoice.pdf',
			new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, ...new Uint8Array(57)]),
		);
		expect(tooli.detectFileType({ path: elf }).warning!.level).toBe('danger');
	});

	it('inspects and strips image metadata without overwriting', () => {
		const photo = tmp.write('photo.jpg', photoJpeg());
		const inspected = tooli.inspectImageMetadata(photo);
		expect(inspected.location!.latitude).toBeCloseTo(37.7749, 4);
		expect(inspected.findings.find((f) => f.label === 'Camera')!.value).toBe('Apple iPhone 15 Pro');

		const result = tooli.stripImageMetadata(photo);
		expect(result.output).toBe(tmp.path('photo-clean.jpg'));
		const cleaned = readFileSync(result.output);
		expect(cleaned.includes('SN-12345')).toBe(false);
		expect(cleaned.includes('Apple')).toBe(false);
		expect(result.kept).toEqual(['Orientation (rotated 90° clockwise)']);
		expect(tooli.inspectImageMetadata(result.output).location).toBeUndefined();

		expect(() => tooli.stripImageMetadata(photo)).toThrow(/already exists/);
		expect(() => tooli.stripImageMetadata(photo, { outputPath: photo })).toThrow(/is the input file/);
		expect(() => tooli.stripImageMetadata(tmp.write('notes.txt', 'hi'))).toThrow(
			/Not a JPEG, PNG, WebP, HEIC or AVIF/,
		);
	});

	it('reads and cleans PDF metadata', async () => {
		const pdf = tmp.write('report.pdf', await samplePdf());
		const meta = await tooli.pdfMetadata(pdf);
		expect(meta.pages).toBe(1);
		expect(meta.fields.Title).toBe('Quarterly numbers');

		const result = await tooli.cleanPdfMetadata(pdf, { fields: { Title: 'Report' } });
		expect(existsSync(result.output)).toBe(true);
		expect(result.before.fields.Author).toBe('Ada Lovelace');
		expect(result.after.fields.Author).toBe('');
		expect(result.after.fields.Title).toBe('Report');
		await expect(tooli.cleanPdfMetadata(tmp.write('fake.pdf', 'not a pdf'))).rejects.toThrow(/valid PDF/);
	});
});
