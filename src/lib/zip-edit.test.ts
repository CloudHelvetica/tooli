import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { bytesSource, extract, readZip, type ZipItem } from './unzip';
import { concatBytes, crc32 } from './zip';
import { deflateRaw, dosTime, editZip } from './zip-edit';

const text = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

function le(size: 2 | 4, value: number): Uint8Array {
	const out = new Uint8Array(size);
	const view = new DataView(out.buffer);
	if (size === 2) view.setUint16(0, value, true);
	else view.setUint32(0, value, true);
	return out;
}

interface Spec {
	name: string;
	data: Uint8Array;
	deflate?: boolean;
	/** Write sizes in a data descriptor after the data (bit 3), with or without its signature. */
	descriptor?: 'signed' | 'unsigned';
	extra?: Uint8Array;
	flags?: number;
}

const TIME = 0x6a2d; // 13:17:26
const DAY = ((2026 - 1980) << 9) | (12 << 5) | 13;
/** An extended timestamp (UT) extra field with a modification time. */
const UT = concatBytes([le(2, 0x5455), le(2, 5), new Uint8Array([1]), le(4, 1_765_000_000)]);
/** An unknown extra field that must survive. */
const CUSTOM = concatBytes([le(2, 0xcafe), le(2, 2), new Uint8Array([7, 7])]);

/** Build a ZIP the way office suites do: deflated parts, data descriptors, extra fields. */
function buildZip(specs: Spec[], comment = '') {
	const parts: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const spec of specs) {
		const name = text(spec.name);
		const packed = spec.deflate ? new Uint8Array(deflateRawSync(spec.data)) : spec.data;
		const crc = crc32(spec.data);
		const flags = (spec.flags ?? 0) | (spec.descriptor ? 8 : 0);
		const extra = spec.extra ?? new Uint8Array();
		const fields = (hidden: boolean) =>
			concatBytes([
				le(2, flags),
				le(2, spec.deflate ? 8 : 0),
				le(2, TIME),
				le(2, DAY),
				le(4, hidden ? 0 : crc),
				le(4, hidden ? 0 : packed.length),
				le(4, hidden ? 0 : spec.data.length),
				le(2, name.length),
				le(2, extra.length),
			]);
		const local = concatBytes([le(4, 0x04034b50), le(2, 20), fields(!!spec.descriptor), name, extra]);
		const descriptor = spec.descriptor
			? concatBytes([
					spec.descriptor === 'signed' ? le(4, 0x08074b50) : new Uint8Array(),
					le(4, crc),
					le(4, packed.length),
					le(4, spec.data.length),
				])
			: new Uint8Array();
		centrals.push(
			concatBytes([
				le(4, 0x02014b50),
				le(2, 0x0314),
				le(2, 20),
				fields(false),
				le(2, 0),
				le(2, 0),
				le(2, 0),
				le(4, 0o100644 * 0x10000),
				le(4, offset),
				name,
				extra,
			]),
		);
		parts.push(local, packed, descriptor);
		offset += local.length + packed.length + descriptor.length;
	}
	const cd = concatBytes(centrals);
	const note = text(comment);
	const end = concatBytes([
		le(4, 0x06054b50),
		le(2, 0),
		le(2, 0),
		le(2, specs.length),
		le(2, specs.length),
		le(4, cd.length),
		le(4, offset),
		le(2, note.length),
		note,
	]);
	return concatBytes([...parts, cd, end]);
}

const xml = (body: string) => text(`<?xml version="1.0" encoding="UTF-8"?>\n${body.repeat(20)}`);
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

const SPECS: Spec[] = [
	{ name: 'mimetype', data: text('application/vnd.oasis.opendocument.text') },
	{ name: 'content.xml', data: xml('<p>Hello</p>'), deflate: true, descriptor: 'signed', extra: UT },
	{ name: 'meta.xml', data: xml('<creator>Jane</creator>'), deflate: true, descriptor: 'unsigned' },
	{ name: 'Thumbnails/thumbnail.png', data: random(300), extra: concatBytes([UT, CUSTOM]) },
	{ name: 'styles.xml', data: xml('<style/>'), deflate: true },
];

/** An entry's stored bytes: local header, data and descriptor, up to the next entry. */
async function stored(zip: Uint8Array) {
	const { items, comment } = await readZip(bytesSource(zip));
	const sorted = [...items].sort((a, b) => a.offset - b.offset);
	const endAt = zip.length - 22 - text(comment).length;
	const cdStart = new DataView(zip.buffer, zip.byteOffset).getUint32(endAt + 16, true);
	const map = new Map<string, Uint8Array>();
	sorted.forEach((item, i) =>
		map.set(item.name, zip.subarray(item.offset, sorted[i + 1]?.offset ?? cdStart)),
	);
	return { items, map };
}

const contents = async (zip: Uint8Array, item: ZipItem) => decode(await extract(bytesSource(zip), item));

describe('editZip', () => {
	const original = buildZip(SPECS, 'kept comment');

	it('copies untouched entries byte for byte and keeps their order', async () => {
		const edited = await editZip(original, { replace: new Map([['meta.xml', text('<meta/>')]]) });
		const before = await stored(original);
		const after = await stored(edited);
		expect(after.items.map((i) => i.name)).toEqual(SPECS.map((s) => s.name));
		for (const name of ['mimetype', 'content.xml', 'Thumbnails/thumbnail.png', 'styles.xml']) {
			expect(after.map.get(name)).toEqual(before.map.get(name));
		}
		// The central directory records are the same apart from offsets.
		const content = (zip: typeof before) => zip.items.find((i) => i.name === 'content.xml')!;
		expect(content(after).record.subarray(0, 42)).toEqual(content(before).record.subarray(0, 42));
		expect(content(after).record.subarray(46)).toEqual(content(before).record.subarray(46));
		expect((await readZip(bytesSource(edited))).comment).toBe('kept comment');
	});

	it('replaces contents, deflating them, with a valid CRC and no data descriptor', async () => {
		const meta = xml('<meta generator="x"/>');
		const edited = await editZip(original, { replace: new Map([['meta.xml', meta]]) });
		const { items } = await readZip(bytesSource(edited));
		const item = items.find((i) => i.name === 'meta.xml')!;
		expect(item).toMatchObject({ method: 8, size: meta.length, flags: 0 });
		expect(item.compressedSize).toBeLessThan(meta.length);
		expect(await contents(edited, item)).toBe(decode(meta));
		// An independent inflater agrees.
		const local = new DataView(edited.buffer, edited.byteOffset + item.offset);
		const start = item.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
		expect(decode(inflateRawSync(edited.subarray(start, start + item.compressedSize)))).toBe(decode(meta));
		// Every other entry still extracts.
		for (const other of items) await extract(bytesSource(edited), other);
	});

	it('stores replacements that would not get smaller', async () => {
		const noise = random(200);
		const edited = await editZip(original, { replace: new Map([['styles.xml', noise]]) });
		const item = (await readZip(bytesSource(edited))).items.find((i) => i.name === 'styles.xml')!;
		expect(item.method).toBe(0);
		expect(await extract(bytesSource(edited), item)).toEqual(noise);
	});

	it('leaves out removed entries', async () => {
		const edited = await editZip(original, { remove: new Set(['Thumbnails/thumbnail.png', 'meta.xml']) });
		const { items } = await readZip(bytesSource(edited));
		expect(items.map((i) => i.name)).toEqual(['mimetype', 'content.xml', 'styles.xml']);
		for (const item of items)
			expect(await contents(edited, item)).toBe(decode(SPECS.find((s) => s.name === item.name)!.data));
		expect(edited.length).toBeLessThan(original.length);
	});

	it('resets timestamps without touching the data, dropping only timestamp extra fields', async () => {
		const date = new Date(1980, 0, 1);
		const edited = await editZip(original, { date });
		const before = await stored(original);
		const after = await stored(edited);
		for (const item of after.items) {
			expect(item.modified).toEqual(date);
			expect(await extract(bytesSource(edited), item)).toEqual(
				await extract(
					bytesSource(original),
					before.items.find((i) => i.name === item.name)!,
				),
			);
		}
		const thumb = after.items.find((i) => i.name === 'Thumbnails/thumbnail.png')!;
		const extra = thumb.record.subarray(46 + thumb.name.length);
		expect(extra).toEqual(CUSTOM);
		const { time, day } = dosTime(date);
		expect(new DataView(thumb.record.buffer, thumb.record.byteOffset).getUint16(12, true)).toBe(time);
		expect(new DataView(thumb.record.buffer, thumb.record.byteOffset).getUint16(14, true)).toBe(day);
		// Unix permissions in the central directory survive.
		expect(new DataView(thumb.record.buffer, thumb.record.byteOffset).getUint32(38, true) >>> 16).toBe(
			0o100644,
		);
	});

	it('returns an identical archive when nothing changes', async () => {
		const plain = buildZip(SPECS);
		expect(await editZip(plain, {})).toEqual(plain);
	});

	it('refuses to change encrypted entries', async () => {
		const zip = buildZip([{ name: 'secret.xml', data: text('x'), flags: 1 }]);
		await expect(editZip(zip, { replace: new Map([['secret.xml', text('y')]]) })).rejects.toThrow(
			'encrypted',
		);
	});

	it('reports truncated archives', async () => {
		const zip = buildZip(SPECS);
		const { items } = await readZip(bytesSource(zip));
		const broken = zip.slice();
		const at = items[1]!.offset;
		broken.set([0, 0, 0, 0], at);
		await expect(editZip(broken, {})).rejects.toThrow('damaged');
	});
});

describe('deflateRaw', () => {
	it('round-trips through zlib', async () => {
		const data = xml('<w:t>Round trip</w:t>');
		expect(decode(inflateRawSync(await deflateRaw(data)))).toBe(decode(data));
	});
});
