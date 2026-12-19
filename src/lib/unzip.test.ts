import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
	blobSource,
	bytesSource,
	canExtract,
	decodeName,
	extract,
	inflateRaw,
	readZip,
	safePath,
	unsafeReasons,
	type ZipItem,
} from './unzip';
import { concatBytes, crc32, createZip } from './zip';

/** Made by Info-ZIP's zip 3.0 on Linux: a folder, a deflated file, a UTF-8 name without the UTF-8 flag, a symlink. */
const CLI_ZIP = Uint8Array.from(
	atob(
		'UEsDBAoAAAAAAOQwZVgAAAAAAAAAAAAAAAAFABwAZG9jcy9VVAkAA4y25mXmpx5rdXgLAAEEAAAAAAQAAAAAUEsDBAoAAAAAAOQwZVhIyRFICgAAAAoAAAAPABwAZG9jcy9yZWFkbWUudHh0VVQJAAOMtuZljLbmZXV4CwABBAAAAAAEAAAAAGhlbGxvIHppcApQSwMEFAAAAAgA5DBlWJqkU/MfAAAAngcAAA0AHABkb2NzL2xvbmcudHh0VVQJAAOMtuZljLbmZXV4CwABBAAAAAAEAAAAAMvJzEtVyE9TKEmtKOHKGeWMckY5o5xRzihnlDPwHABQSwMECgAAAAAA5DBlWL+UXFELAAAACwAAAAkAHABjYWbDqS50eHRVVAkAA4y25mWMtuZldXgLAAEEAAAAAAQAAAAAw6ltb2ppIOKckwpQSwMECgAAAAAA5DBlWENlgvEPAAAADwAAAAQAHABsaW5rVVQJAAOMtuZljLbmZXV4CwABBAAAAAAEAAAAAGRvY3MvcmVhZG1lLnR4dFBLAQIeAwoAAAAAAOQwZVgAAAAAAAAAAAAAAAAFABgAAAAAAAAAEADtQQAAAABkb2NzL1VUBQADjLbmZXV4CwABBAAAAAAEAAAAAFBLAQIeAwoAAAAAAOQwZVhIyRFICgAAAAoAAAAPABgAAAAAAAEAAACkgT8AAABkb2NzL3JlYWRtZS50eHRVVAUAA4y25mV1eAsAAQQAAAAABAAAAABQSwECHgMUAAAACADkMGVYmqRT8x8AAACeBwAADQAYAAAAAAABAAAApIGSAAAAZG9jcy9sb25nLnR4dFVUBQADjLbmZXV4CwABBAAAAAAEAAAAAFBLAQIeAwoAAAAAAOQwZVi/lFxRCwAAAAsAAAAJABgAAAAAAAEAAACkgfgAAABjYWbDqS50eHRVVAUAA4y25mV1eAsAAQQAAAAABAAAAABQSwECHgMKAAAAAADkMGVYQ2WC8Q8AAAAPAAAABAAYAAAAAAAAAAAA/6FGAQAAbGlua1VUBQADjLbmZXV4CwABBAAAAAAEAAAAAFBLBQYAAAAABQAFAIwBAACTAQAAAAA=',
	),
	(c) => c.charCodeAt(0),
);

const text = (s: string) => new TextEncoder().encode(s);

interface Spec {
	name: string | Uint8Array;
	data?: Uint8Array;
	deflate?: boolean;
	flags?: number;
	method?: number;
	/** Store sizes and offset as 0xFFFFFFFF with a ZIP64 extra field. */
	zip64?: boolean;
	extra?: Uint8Array;
	/** Override the CRC stored in the headers. */
	crc?: number;
	/** Override the uncompressed size stored in the headers. */
	size?: number;
	unixMode?: number;
}

function le(size: 2 | 4 | 8, value: number): Uint8Array {
	const out = new Uint8Array(size);
	const view = new DataView(out.buffer);
	if (size === 2) view.setUint16(0, value, true);
	else if (size === 4) view.setUint32(0, value, true);
	else view.setBigUint64(0, BigInt(value), true);
	return out;
}

/** Build a ZIP with full control over its headers. */
function buildZip(
	specs: Spec[],
	options: { prefix?: Uint8Array; comment?: string; zip64End?: boolean } = {},
) {
	const prefix = options.prefix ?? new Uint8Array();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const spec of specs) {
		const name = typeof spec.name === 'string' ? text(spec.name) : spec.name;
		const data = spec.data ?? new Uint8Array();
		const packed = spec.deflate ? new Uint8Array(deflateRawSync(data)) : data;
		const method = spec.method ?? (spec.deflate ? 8 : 0);
		const crc = spec.crc ?? crc32(data);
		const size = spec.size ?? data.length;
		const z = spec.zip64;
		const zipExtra = z
			? concatBytes([le(2, 1), le(2, 24), le(8, size), le(8, packed.length), le(8, offset)])
			: new Uint8Array();
		const extra = concatBytes([zipExtra, spec.extra ?? new Uint8Array()]);
		const common = concatBytes([
			le(2, spec.flags ?? 0),
			le(2, method),
			le(2, 0x3000), // 06:00:00
			le(2, ((2024 - 1980) << 9) | (3 << 5) | 5),
			le(4, crc),
			le(4, z ? 0xffffffff : packed.length),
			le(4, z ? 0xffffffff : size),
			le(2, name.length),
		]);
		const local = concatBytes([le(4, 0x04034b50), le(2, 20), common, le(2, 0), name]);
		const central = concatBytes([
			le(4, 0x02014b50),
			le(2, spec.unixMode !== undefined ? 0x0314 : 20),
			le(2, 20),
			common,
			le(2, extra.length),
			le(2, 0),
			le(2, 0),
			le(2, 0),
			le(4, (spec.unixMode ?? 0) * 0x10000),
			le(4, z ? 0xffffffff : offset),
			name,
			extra,
		]);
		locals.push(local, packed);
		centrals.push(central);
		offset += local.length + packed.length;
	}
	const cd = concatBytes(centrals);
	const comment = text(options.comment ?? '');
	const parts = [prefix, ...locals, cd];
	if (options.zip64End) {
		const record = concatBytes([
			le(4, 0x06064b50),
			le(8, 44),
			le(2, 45),
			le(2, 45),
			le(4, 0),
			le(4, 0),
			le(8, specs.length),
			le(8, specs.length),
			le(8, cd.length),
			le(8, offset),
		]);
		const locator = concatBytes([le(4, 0x07064b50), le(4, 0), le(8, offset + cd.length), le(4, 1)]);
		parts.push(record, locator);
	}
	const big = options.zip64End;
	parts.push(
		concatBytes([
			le(4, 0x06054b50),
			le(2, 0),
			le(2, 0),
			le(2, big ? 0xffff : specs.length),
			le(2, big ? 0xffff : specs.length),
			le(4, big ? 0xffffffff : cd.length),
			le(4, big ? 0xffffffff : offset),
			le(2, comment.length),
			comment,
		]),
	);
	return concatBytes(parts);
}

const byName = (items: ZipItem[], name: string) => items.find((i) => i.name === name)!;

describe('readZip and extract', () => {
	it('reads a ZIP made by the zip command', async () => {
		const source = bytesSource(CLI_ZIP);
		const zip = await readZip(source);
		expect(zip.items.map((i) => i.name)).toEqual([
			'docs/',
			'docs/readme.txt',
			'docs/long.txt',
			'café.txt',
			'link',
		]);
		const folder = byName(zip.items, 'docs/');
		expect(folder.directory).toBe(true);
		const long = byName(zip.items, 'docs/long.txt');
		expect(long).toMatchObject({ method: 8, size: 1950, encryption: 'none' });
		// The extended timestamp (UTC) wins over the DOS date.
		expect(long.modified!.toISOString()).toBe('2024-03-05T06:07:08.000Z');
		expect(new TextDecoder().decode(await extract(source, long))).toBe('line of text\n'.repeat(150));
		expect(new TextDecoder().decode(await extract(source, byName(zip.items, 'café.txt')))).toBe('émoji ✓\n');
		const link = byName(zip.items, 'link');
		expect(link.symlink).toBe(true);
		expect(link.unsafe).toEqual(['symbolic link']);
		expect(zip.warnings.some((w) => w.includes('1 path is unsafe'))).toBe(true);
	});

	it("reads Tooli's own ZIPs, from a Blob", async () => {
		const bytes = createZip([
			{ name: 'a.txt', data: text('alpha'), date: new Date(2025, 0, 2, 3, 4, 6) },
			{ name: 'sub/ü.bin', data: new Uint8Array([0, 1, 2, 255]) },
		]);
		const source = blobSource(new Blob([bytes as Uint8Array<ArrayBuffer>]));
		const zip = await readZip(source);
		expect(zip.items.map((i) => i.name)).toEqual(['a.txt', 'sub/ü.bin']);
		expect(zip.items[0]!.modified).toEqual(new Date(2025, 0, 2, 3, 4, 6));
		expect(zip.warnings).toEqual([]);
		expect(await extract(source, zip.items[1]!)).toEqual(new Uint8Array([0, 1, 2, 255]));
		// Each item carries its flags and raw central directory record, for rewriting.
		const centralStart = new DataView(bytes.buffer).getUint32(bytes.length - 22 + 16, true);
		expect(zip.items[0]!.flags).toBe(0x0800);
		expect(zip.items[0]!.record).toEqual(bytes.subarray(centralStart, centralStart + 46 + 5));
	});

	it('reads ZIP64 archives, a comment and data prepended to the archive', async () => {
		const data = text('x'.repeat(5000));
		const bytes = buildZip(
			[
				{ name: 'big.txt', data, deflate: true, zip64: true },
				{ name: 'small.txt', data: text('hi'), zip64: true },
			],
			{ zip64End: true, prefix: text('#!/bin/sh\nexit 0\n'), comment: 'made for a test' },
		);
		const source = bytesSource(bytes);
		const zip = await readZip(source);
		expect(zip.zip64).toBe(true);
		expect(zip.prefix).toBe(17);
		expect(zip.comment).toBe('made for a test');
		expect(byName(zip.items, 'big.txt')).toMatchObject({ size: 5000, method: 8 });
		expect(await extract(source, byName(zip.items, 'big.txt'))).toEqual(data);
		expect(new TextDecoder().decode(await extract(source, byName(zip.items, 'small.txt')))).toBe('hi');
	});

	it('flags encryption and methods browsers cannot unpack', async () => {
		const aesExtra = concatBytes([
			le(2, 0x9901),
			le(2, 7),
			le(2, 2),
			text('AE'),
			new Uint8Array([3]),
			le(2, 8),
		]);
		const bytes = buildZip([
			{ name: 'secret.txt', data: text('x'), flags: 1 },
			{ name: 'aes.txt', data: text('x'), flags: 1, method: 99, extra: aesExtra },
			{ name: 'packed.bz2', data: text('x'), method: 12 },
		]);
		const source = bytesSource(bytes);
		const { items } = await readZip(source);
		expect(items.map((i) => i.encryption)).toEqual(['zipcrypto', 'aes', 'none']);
		expect(byName(items, 'aes.txt').method).toBe(8);
		expect(items.map(canExtract)).toEqual([false, false, false]);
		await expect(extract(source, items[0]!)).rejects.toThrow('password-protected');
		await expect(extract(source, items[2]!)).rejects.toThrow(
			"BZIP2 compression, which browsers can't unpack",
		);
	});

	it('catches corrupt data, wrong checksums and files larger than stated', async () => {
		const data = text('hello hello hello hello');
		const source = bytesSource(
			buildZip([
				{ name: 'bad-crc.txt', data, crc: 1234 },
				{ name: 'liar.txt', data: text('y'.repeat(4000)), deflate: true, size: 10 },
				{ name: 'garbage.txt', data: text('not deflate at all'), method: 8, size: 50 },
			]),
		);
		const { items } = await readZip(source);
		await expect(extract(source, items[0]!)).rejects.toThrow('checksum (CRC-32)');
		await expect(extract(source, items[1]!)).rejects.toThrow('more than its stated size');
		await expect(extract(source, items[2]!)).rejects.toThrow(/corrupt|size/);
	});

	it('uses the Info-ZIP Unicode path, and CP437 for legacy names', async () => {
		const legacy = new Uint8Array([0x8e, 0x2e, 0x74, 0x78, 0x74]); // "Ä.txt" in CP437
		const unicode = (raw: Uint8Array, name: string) =>
			concatBytes([
				le(2, 0x7075),
				le(2, 5 + text(name).length),
				new Uint8Array([1]),
				le(4, crc32(raw)),
				text(name),
			]);
		const raw = text('old.txt');
		const { items } = await readZip(
			bytesSource(
				buildZip([
					{ name: legacy },
					{ name: raw, extra: unicode(raw, 'новый.txt') },
					{ name: text('stale.txt'), extra: unicode(text('different'), 'ignored.txt') },
				]),
			),
		);
		expect(items.map((i) => i.name)).toEqual(['Ä.txt', 'новый.txt', 'stale.txt']);
	});

	it('warns about zip bombs, overlapping entries and duplicate names', async () => {
		const zeros = new Uint8Array(5 * 1024 * 1024);
		const bytes = buildZip([
			{ name: 'zeros.bin', data: zeros, deflate: true },
			{ name: 'Readme', data: text('a') },
			{ name: 'README', data: text('b') },
		]);
		const zip = await readZip(bytesSource(bytes));
		expect(zip.warnings.some((w) => w.includes('zip bomb'))).toBe(true);
		expect(zip.warnings.some((w) => w.includes('more than once'))).toBe(true);

		// Point the second entry at the first one's data, like overlapping-file bombs do.
		const overlap = buildZip([
			{ name: 'a', data: text('aaaa') },
			{ name: 'b', data: text('bbbb') },
		]);
		const view = new DataView(overlap.buffer);
		const second = overlap.length - 22 - (46 + 1);
		view.setUint32(second + 42, 0, true);
		const overlapping = await readZip(bytesSource(overlap));
		expect(overlapping.warnings.some((w) => w.includes('shares data'))).toBe(true);
	});

	it('explains files that are not ZIPs or are broken', async () => {
		await expect(readZip(bytesSource(text('just some text, definitely not a zip')))).rejects.toThrow(
			'This is not a ZIP file.',
		);
		await expect(readZip(bytesSource(new Uint8Array(5)))).rejects.toThrow('too small');
		const zip = buildZip([{ name: 'a.txt', data: text('hello') }]);
		await expect(readZip(bytesSource(zip.subarray(0, zip.length - 22)))).rejects.toThrow(
			'table of contents is missing',
		);
		const shifted = zip.slice();
		new DataView(shifted.buffer).setUint32(shifted.length - 6, 9999, true); // central directory offset
		await expect(readZip(bytesSource(shifted))).rejects.toThrow(/damaged/);
		const { items } = await readZip(bytesSource(zip));
		await expect(extract(bytesSource(zip.subarray(0, 37)), items[0]!)).rejects.toThrow(/damaged|cut short/);
	});

	it('refuses split archives', async () => {
		const zip = buildZip([{ name: 'a.txt', data: text('x') }]);
		new DataView(zip.buffer).setUint16(zip.length - 18, 2, true); // this disk = 2
		await expect(readZip(bytesSource(zip))).rejects.toThrow('split');
	});
});

describe('an unneeded ZIP64 record', () => {
	it('reads archives that end with one, as PyTorch writes them', async () => {
		const plain = createZip([{ name: 'a.txt', data: new TextEncoder().encode('hello') }]);
		const end = plain.length - 22;
		const eocd = new DataView(plain.buffer, plain.byteOffset + end, 22);
		const cdSize = eocd.getUint32(12, true);
		const cdOffset = eocd.getUint32(16, true);
		const record = new Uint8Array(56);
		const rv = new DataView(record.buffer);
		rv.setUint32(0, 0x06064b50, true);
		rv.setBigUint64(4, 44n, true);
		rv.setUint16(12, 45, true);
		rv.setUint16(14, 45, true);
		rv.setBigUint64(24, 1n, true);
		rv.setBigUint64(32, 1n, true);
		rv.setBigUint64(40, BigInt(cdSize), true);
		rv.setBigUint64(48, BigInt(cdOffset), true);
		const locator = new Uint8Array(20);
		const lv = new DataView(locator.buffer);
		lv.setUint32(0, 0x07064b50, true);
		lv.setBigUint64(8, BigInt(end), true);
		lv.setUint32(16, 1, true);
		const bytes = concatBytes([plain.subarray(0, end), record, locator, plain.subarray(end)]);
		const source = bytesSource(bytes);
		const zip = await readZip(source);
		expect(zip.prefix).toBe(0);
		expect(new TextDecoder().decode(await extract(source, zip.items[0]!))).toBe('hello');
	});
});

describe('inflateRaw', () => {
	it('stops at the limit', async () => {
		const packed = new Uint8Array(deflateRawSync(new Uint8Array(100_000)));
		await expect(inflateRaw(packed, 1000)).rejects.toThrow('stated size');
		expect((await inflateRaw(packed, 100_000)).length).toBe(100_000);
	});
});

describe('names', () => {
	it('decodes UTF-8, flagged or not, else CP437', () => {
		expect(decodeName(text('plain.txt'), false)).toBe('plain.txt');
		expect(decodeName(text('café.txt'), false)).toBe('café.txt');
		expect(decodeName(new Uint8Array([0x81, 0x62, 0x65, 0x72]), false)).toBe('über');
	});

	it('finds unsafe paths', () => {
		expect(unsafeReasons('docs/a.txt')).toEqual([]);
		expect(unsafeReasons('../../etc/passwd')).toEqual(['goes up a folder (../)']);
		expect(unsafeReasons('/etc/passwd')).toEqual(['absolute path']);
		expect(unsafeReasons('C:\\Windows\\evil.dll')).toEqual(['absolute path']);
		expect(unsafeReasons('a\\..\\..\\b')).toEqual(['goes up a folder (../)']);
		expect(unsafeReasons('dots..are..fine')).toEqual([]);
	});

	it('cleans paths for extraction', () => {
		expect(safePath('../../etc/passwd')).toBe('etc/passwd');
		expect(safePath('/abs/./x//y.txt')).toBe('abs/x/y.txt');
		expect(safePath('C:\\Windows\\evil.dll')).toBe('Windows/evil.dll');
		expect(safePath('ok/name.txt')).toBe('ok/name.txt');
	});
});
