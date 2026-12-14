import { describe, expect, it } from 'vitest';
import { bytesSource, extract, readZip } from './unzip';
import { concatBytes, crc32, crc32Blob, createZip, createZipBlob, deflate } from './zip';

const text = (s: string) => new TextEncoder().encode(s);

describe('crc32', () => {
	it('matches the standard check value', () => {
		expect(crc32(text('123456789'))).toBe(0xcbf43926);
		expect(crc32(new Uint8Array())).toBe(0);
	});

	it('can continue from a previous value', () => {
		expect(crc32(text('6789'), crc32(text('12345')))).toBe(0xcbf43926);
	});
});

describe('createZip', () => {
	const date = new Date(2024, 4, 17, 13, 45, 30);
	const zip = createZip([
		{ name: 'a.txt', data: text('hello'), date },
		{ name: 'folder/b é.txt', data: text('world!'), date },
	]);
	const view = new DataView(zip.buffer);

	it('writes local headers, a central directory and an end record', () => {
		expect(view.getUint32(0, true)).toBe(0x04034b50);
		const end = zip.length - 22;
		expect(view.getUint32(end, true)).toBe(0x06054b50);
		expect(view.getUint16(end + 10, true)).toBe(2);
		const centralOffset = view.getUint32(end + 16, true);
		expect(view.getUint32(centralOffset, true)).toBe(0x02014b50);
		expect(centralOffset + view.getUint32(end + 12, true)).toBe(end);
	});

	it('stores data uncompressed with CRC, sizes, UTF-8 names and DOS dates', () => {
		expect(view.getUint16(6, true)).toBe(0x0800);
		expect(view.getUint16(8, true)).toBe(0);
		expect(view.getUint32(14, true)).toBe(crc32(text('hello')));
		expect(view.getUint32(18, true)).toBe(5);
		expect(new TextDecoder().decode(zip.subarray(30, 35))).toBe('a.txt');
		expect(new TextDecoder().decode(zip.subarray(35, 40))).toBe('hello');
		expect(view.getUint16(10, true)).toBe((13 << 11) | (45 << 5) | 15);
		expect(view.getUint16(12, true)).toBe(((2024 - 1980) << 9) | (5 << 5) | 17);
		const second = 30 + 5 + 5;
		const nameLength = view.getUint16(second + 26, true);
		expect(new TextDecoder().decode(zip.subarray(second + 30, second + 30 + nameLength))).toBe(
			'folder/b é.txt',
		);
	});

	it('records each entry’s local header offset', () => {
		const end = zip.length - 22;
		let central = view.getUint32(end + 16, true);
		const offsets: number[] = [];
		for (let i = 0; i < 2; i++) {
			offsets.push(view.getUint32(central + 42, true));
			central += 46 + view.getUint16(central + 28, true);
		}
		expect(offsets).toEqual([0, 40]);
		expect(view.getUint32(40, true)).toBe(0x04034b50);
	});

	it('makes a valid empty archive', () => {
		expect(createZip([])).toHaveLength(22);
	});
});

describe('createZipBlob', () => {
	const date = new Date(2024, 4, 17, 13, 45, 30);
	const big = new Uint8Array(300_000).map((_, i) => (i * 7) & 0xff);

	it('writes the same archive as createZip, from Blobs', async () => {
		const entries = [
			{ name: 'a.txt', data: text('hello'), date },
			{ name: 'big.bin', data: big, date },
		];
		const fractions: number[] = [];
		const blob = await createZipBlob(
			entries.map((e) => ({ ...e, data: new Blob([e.data]) })),
			(f) => fractions.push(f),
		);
		expect(blob.type).toBe('application/zip');
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(createZip(entries));
		expect(fractions.at(-1)).toBe(1);
	});

	it('computes a Blob’s CRC in chunks', async () => {
		expect(await crc32Blob(new Blob([big]))).toBe(crc32(big));
	});
});

describe('concatBytes', () => {
	it('joins arrays', () => {
		expect([...concatBytes([new Uint8Array([1, 2]), new Uint8Array(), new Uint8Array([3])])]).toEqual([
			1, 2, 3,
		]);
	});
});

describe('deflated entries', () => {
	it('writes deflated data when it is smaller, and stored data otherwise', async () => {
		const xml = text('<row><c>1</c></row>'.repeat(500));
		const tiny = text('ab');
		const zip = createZip([
			{ name: 'big.xml', data: xml, deflated: await deflate(xml) },
			{ name: 'tiny.txt', data: tiny, deflated: await deflate(tiny) },
		]);
		expect(zip.length).toBeLessThan(xml.length / 10);
		const source = bytesSource(zip);
		const { items } = await readZip(source);
		expect(items.map((i) => [i.name, i.method, i.size])).toEqual([
			['big.xml', 8, xml.length],
			['tiny.txt', 0, 2],
		]);
		expect(await extract(source, items[0]!)).toEqual(xml);
		expect(await extract(source, items[1]!)).toEqual(tiny);
	});
});
