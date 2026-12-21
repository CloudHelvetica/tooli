import { describe, expect, it } from 'vitest';
import { jpegOrientation, orientationOf, parseTiff, startsWith } from '~/lib/exif';
import {
	buildJpeg,
	buildPng,
	buildTiff,
	buildWebp,
	JFIF_APP0,
	JPEG_IMAGE_DATA,
	jpegApp1Exif,
	jpegSegment,
	pngChunk,
	webpChunk,
	type TiffSpec,
} from '~/lib/testing/images';
import { box, buildHeif, ispe, u32 } from '~/lib/testing/heif';
import { crc32, concatBytes } from '~/lib/zip';
import { detectFormat, stripMetadata, xmpCoordinate, xmpProperty, type StripOptions } from './image-metadata';

const KEEP: StripOptions = { keepOrientation: true, keepColorProfile: true };
const DROP_ALL: StripOptions = { keepOrientation: false, keepColorProfile: false };
const text = (s: string) => new TextEncoder().encode(s);
const contains = (haystack: Uint8Array, needle: string) =>
	new TextDecoder('latin1').decode(haystack).includes(needle);

const PHOTO: TiffSpec = {
	image: [
		{ tag: 0x010f, type: 'ascii', value: 'Apple' },
		{ tag: 0x0110, type: 'ascii', value: 'iPhone 15 Pro' },
		{ tag: 0x0112, type: 'short', value: [6] },
		{ tag: 0x0131, type: 'ascii', value: '17.4.1' },
		{ tag: 0x0132, type: 'ascii', value: '2024:05:17 14:00:00' },
	],
	exif: [
		{ tag: 0x829a, type: 'rational', value: [1, 120] },
		{ tag: 0x829d, type: 'rational', value: [178, 100] },
		{ tag: 0x8827, type: 'short', value: [80] },
		{ tag: 0x9003, type: 'ascii', value: '2024:05:17 13:45:30' },
		{ tag: 0x9011, type: 'ascii', value: '+02:00' },
		{ tag: 0xa431, type: 'ascii', value: 'SN-12345' },
		{ tag: 0x927c, type: 'undefined', value: new Uint8Array(64) },
		{ tag: 0x9286, type: 'undefined', value: text('ASCII\0\0\0Holiday!') },
	],
	gps: [
		{ tag: 1, type: 'ascii', value: 'N' },
		{ tag: 2, type: 'rational', value: [37, 1, 46, 1, 2964, 100] },
		{ tag: 3, type: 'ascii', value: 'W' },
		{ tag: 4, type: 'rational', value: [122, 1, 25, 1, 984, 100] },
		{ tag: 6, type: 'rational', value: [125, 10] },
	],
	thumbnail: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
};

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description xmp:CreatorTool="Lightroom &amp; Co"
 exif:GPSLatitude="51,30.45N" exif:GPSLongitude="0,7.5W"><dc:creator><rdf:Seq><rdf:li>Ada Lovelace</rdf:li></rdf:Seq></dc:creator>
 <photoshop:City>London</photoshop:City><xmpMM:History/></rdf:Description></rdf:RDF></x:xmpmeta>`;

function iptcIrb(): Uint8Array {
	const record = (dataset: number, value: string) => {
		const v = text(value);
		return concatBytes([new Uint8Array([0x1c, 2, dataset, v.length >> 8, v.length & 0xff]), v]);
	};
	const data = concatBytes([record(80, 'Jane Doe'), record(90, 'Paris'), record(25, 'a'), record(25, 'b')]);
	const head = new Uint8Array(12);
	head.set(text('8BIM'));
	new DataView(head.buffer).setUint16(4, 0x0404);
	// empty Pascal name (1 byte) + pad (1 byte)
	new DataView(head.buffer).setUint32(8, data.length);
	return concatBytes([text('Photoshop 3.0\0'), head, data, new Uint8Array(data.length % 2)]);
}

const ICC = jpegSegment(0xe2, concatBytes([text('ICC_PROFILE\0'), new Uint8Array([1, 1, 9, 9, 9])]));
const ADOBE = jpegSegment(0xee, concatBytes([text('Adobe'), new Uint8Array([0, 100, 0, 0, 0, 0, 1])]));

const photoJpeg = () =>
	buildJpeg(
		[
			JFIF_APP0,
			jpegApp1Exif(buildTiff(PHOTO)),
			jpegSegment(0xe1, `http://ns.adobe.com/xap/1.0/\0${XMP}`),
			ICC,
			jpegSegment(0xe2, 'MPF\0II*\0'),
			jpegSegment(0xed, iptcIrb()),
			jpegSegment(0xec, 'Ducky\0\0\0'),
			ADOBE,
			jpegSegment(0xfe, 'Shot by me'),
		],
		concatBytes([new Uint8Array([0xff, 0xd8, 0xff, 0xe1]), text('second image with Exif GPS')]),
	);

describe('detectFormat', () => {
	it('recognises JPEG, PNG and WebP by their bytes', () => {
		expect(detectFormat(buildJpeg([]))).toBe('jpeg');
		expect(detectFormat(buildPng([]))).toBe('png');
		expect(detectFormat(buildWebp(0, []))).toBe('webp');
		expect(detectFormat(text('GIF89a'))).toBeNull();
	});

	it('explains unsupported files', () => {
		expect(() => stripMetadata(text('GIF89a....'), KEEP)).toThrow(/Not a JPEG, PNG, WebP, HEIC or AVIF/);
	});
});

describe('JPEG', () => {
	it('removes every metadata block but keeps the image data intact', () => {
		const result = stripMetadata(photoJpeg(), DROP_ALL);
		expect(result.format).toBe('jpeg');
		const out = result.bytes;
		expect(out).toEqual(buildJpeg([JFIF_APP0, ADOBE]));
		for (const secret of [
			'Exif',
			'iPhone',
			'Ada',
			'Jane',
			'Ducky',
			'Shot by me',
			'second image',
			'ICC_PROFILE',
			'MPF',
		]) {
			expect(contains(out, secret), secret).toBe(false);
		}
		expect(result.removed.map((r) => r.split(' · ')[0])).toEqual([
			'EXIF',
			'XMP',
			'Colour profile',
			'Multi-picture index',
			'IPTC / Photoshop',
			'APP12 “Ducky”',
			'Comment',
			'Extra embedded images (e.g. HDR gain map, depth map)',
		]);
	});

	it('keeps the colour profile and re-adds only the orientation when asked', () => {
		const result = stripMetadata(photoJpeg(), KEEP);
		expect(result.kept).toEqual(['Orientation (rotated 90° clockwise)', 'Colour profile']);
		expect(jpegOrientation(result.bytes)).toBe(6);
		expect(contains(result.bytes, 'ICC_PROFILE')).toBe(true);
		expect(contains(result.bytes, 'iPhone')).toBe(false);
		// SOI, JFIF, then the minimal EXIF block.
		const app1 = 2 + JFIF_APP0.length;
		expect([...result.bytes.subarray(app1, app1 + 4)]).toEqual([0xff, 0xe1, 0, 34]);
		expect(orientationOf(parseTiff(result.bytes.subarray(app1 + 10, app1 + 36)))).toBe(6);
	});

	it('summarises what it removed', () => {
		const { findings, location, orientation } = stripMetadata(photoJpeg(), KEEP);
		const get = (label: string) => findings.find((f) => f.label === label);
		expect(location!.latitude).toBeCloseTo(37.7749, 4);
		expect(location!.longitude).toBeCloseTo(-122.4194, 4);
		expect(orientation).toBe(6);
		expect(get('GPS location')).toEqual({
			label: 'GPS location',
			value: '37.774900, -122.419400',
			sensitive: true,
		});
		expect(get('GPS altitude')!.value).toBe('12.5 m');
		expect(get('Camera')!.value).toBe('Apple iPhone 15 Pro');
		expect(get('Settings')!.value).toBe('1/120 s · f/1.8 · ISO 80');
		expect(get('Taken')!.value).toBe('2024-05-17 13:45:30 +02:00');
		expect(get('Modified')!.value).toBe('2024-05-17 14:00:00');
		expect(get('Software')!.value).toBe('17.4.1');
		expect(get('Camera serial number')).toMatchObject({ value: 'SN-12345', sensitive: true });
		expect(get('Comment')!.value).toBe('Holiday!');
		expect(get('Maker notes')!.sensitive).toBe(true);
		expect(get('Embedded thumbnail')!.value).toMatch(/before it was cropped/);
		expect(get('Orientation')!.value).toBe('rotated 90° clockwise');
		expect(get('Creator')!.value).toBe('Ada Lovelace');
		expect(get('Created with')!.value).toBe('Lightroom & Co');
		expect(get('Place')!.value).toBe('London');
		expect(get('Edit history')).toBeDefined();
		expect(get('By-line')!.value).toBe('Jane Doe');
		expect(get('City')!.value).toBe('Paris');
		expect(get('Keywords')!.value).toBe('a, b');
		expect(findings.filter((f) => f.label === 'Comment').map((f) => f.value)).toContain('Shot by me');
	});

	it('does not add an orientation block to an upright photo', () => {
		const upright = buildJpeg([
			jpegApp1Exif(buildTiff({ image: [{ tag: 0x0112, type: 'short', value: [1] }] })),
		]);
		expect(stripMetadata(upright, KEEP).bytes).toEqual(buildJpeg([]));
	});

	it('is idempotent', () => {
		const once = stripMetadata(photoJpeg(), KEEP).bytes;
		const twice = stripMetadata(once, KEEP);
		expect(twice.bytes).toEqual(once);
		expect(twice.removed).toEqual(['EXIF · 36 B']);
	});

	it('reports malformed EXIF instead of failing', () => {
		const result = stripMetadata(buildJpeg([jpegSegment(0xe1, 'Exif\0\0nonsense')]), KEEP);
		expect(result.bytes).toEqual(buildJpeg([]));
		expect(result.findings).toEqual([{ label: 'EXIF', value: 'Present but unreadable (malformed)' }]);
	});

	it('rejects truncated or corrupt files', () => {
		const full = photoJpeg();
		expect(() => stripMetadata(full.subarray(0, 30), KEEP)).toThrow(/truncated/);
		const corrupt = full.slice();
		corrupt[2 + JFIF_APP0.length] = 0x00;
		expect(() => stripMetadata(corrupt, KEEP)).toThrow(/corrupt/);
	});

	it('copies scan data containing stuffed bytes and restart markers', () => {
		const out = stripMetadata(buildJpeg([jpegSegment(0xfe, 'x')]), KEEP).bytes;
		expect(out.subarray(2, 2 + JPEG_IMAGE_DATA.length)).toEqual(JPEG_IMAGE_DATA);
	});
});

describe('PNG', () => {
	const exif = buildTiff({ ...PHOTO, littleEndian: true });
	const png = () =>
		buildPng(
			[
				pngChunk('sRGB', new Uint8Array([0])),
				pngChunk('iCCP', concatBytes([text('icc\0\0'), new Uint8Array([1, 2])])),
				pngChunk('pHYs', new Uint8Array(9)),
				pngChunk('eXIf', exif),
				pngChunk('tEXt', 'parameters\0a cat in a hat, steps: 20'),
				pngChunk('iTXt', `XML:com.adobe.xmp\0\0\0\0\0${XMP}`),
				pngChunk('iTXt', 'Author\0\0\0en\0\0Grace'),
				pngChunk('zTXt', 'Comment\0\0xyz'),
				pngChunk('tIME', new Uint8Array([0x07, 0xe8, 5, 17, 13, 45, 30])),
				pngChunk('prVt', 'private'),
			],
			text('trailing'),
		);

	it('keeps rendering chunks and drops the rest', () => {
		const result = stripMetadata(png(), DROP_ALL);
		expect(result.bytes).toEqual(
			buildPng([pngChunk('sRGB', new Uint8Array([0])), pngChunk('pHYs', new Uint8Array(9))]),
		);
		expect(result.removed.map((r) => r.split(' · ')[0])).toEqual([
			'Colour profile',
			'EXIF',
			'Text ×3',
			'Compressed text',
			'Timestamp',
			'“prVt” chunk',
			'Data after the image',
		]);
	});

	it('summarises text chunks, XMP and EXIF', () => {
		const { findings, location } = stripMetadata(png(), KEEP);
		const values = Object.fromEntries(findings.map((f) => [f.label, f.value]));
		expect(values.parameters).toBe('a cat in a hat, steps: 20');
		expect(values.Author).toBe('Grace');
		expect(values.Comment).toBe('(compressed text)');
		expect(values['Last modified']).toBe('2024-05-17 13:45:30 UTC');
		expect(values.Creator).toBe('Ada Lovelace');
		expect(values.Camera).toBe('Apple iPhone 15 Pro');
		expect(location!.latitude).toBeCloseTo(37.7749, 4);
	});

	it('keeps iCCP and writes an orientation-only eXIf chunk with a valid CRC', () => {
		const out = stripMetadata(png(), KEEP).bytes;
		const view = new DataView(out.buffer, out.byteOffset);
		// signature (8) + IHDR (25) → eXIf
		const at = 8 + 25;
		expect(new TextDecoder().decode(out.subarray(at + 4, at + 8))).toBe('eXIf');
		const length = view.getUint32(at);
		expect(orientationOf(parseTiff(out.subarray(at + 8, at + 8 + length)))).toBe(6);
		expect(view.getUint32(at + 8 + length)).toBe(crc32(out.subarray(at + 4, at + 8 + length)));
		expect(contains(out, 'iCCP')).toBe(true);
		expect(contains(out, 'cat in a hat')).toBe(false);
	});

	it('rejects truncated PNGs', () => {
		expect(() => stripMetadata(png().subarray(0, 60), KEEP)).toThrow(/truncated/);
	});
});

describe('WebP', () => {
	const exif = concatBytes([text('Exif\0\0'), buildTiff({ ...PHOTO, littleEndian: true })]);
	const webp = () =>
		buildWebp(
			0x20 | 0x10 | 0x08 | 0x04,
			[webpChunk('ICCP', new Uint8Array([1, 2, 3])), webpChunk('ALPH', new Uint8Array([9]))],
			[webpChunk('EXIF', exif), webpChunk('XMP ', XMP), webpChunk('ZZZZ', 'junk')],
		);

	it('drops EXIF and XMP, clears their flags and fixes the RIFF size', () => {
		const result = stripMetadata(webp(), DROP_ALL);
		const out = result.bytes;
		expect(out).toEqual(buildWebp(0x10, [webpChunk('ALPH', new Uint8Array([9]))]));
		expect(new DataView(out.buffer, out.byteOffset).getUint32(4, true)).toBe(out.length - 8);
		expect(result.removed.map((r) => r.split(' · ')[0])).toEqual([
			'Colour profile',
			'EXIF',
			'XMP',
			'“ZZZZ” chunk',
		]);
		expect(result.findings.find((f) => f.label === 'GPS location')).toBeDefined();
	});

	it('keeps the ICC profile and re-adds orientation', () => {
		const result = stripMetadata(webp(), KEEP);
		const out = result.bytes;
		expect(out[20]! & 0x20).toBe(0x20);
		expect(out[20]! & 0x08).toBe(0x08);
		expect(out[20]! & 0x04).toBe(0);
		expect(contains(out, 'ICCP')).toBe(true);
		const exifAt = out.length - 8 - 26;
		expect(startsWith(out, 'EXIF', exifAt)).toBe(true);
		expect(orientationOf(parseTiff(out.subarray(exifAt + 8)))).toBe(6);
		expect(new DataView(out.buffer, out.byteOffset).getUint32(4, true)).toBe(out.length - 8);
	});
});

describe('XMP helpers', () => {
	it('reads attributes, elements and list items', () => {
		expect(xmpProperty(XMP, 'xmp:CreatorTool')).toBe('Lightroom & Co');
		expect(xmpProperty(XMP, 'dc:creator')).toBe('Ada Lovelace');
		expect(xmpProperty(XMP, 'photoshop:City')).toBe('London');
		expect(xmpProperty(XMP, 'photoshop:Country')).toBe('');
	});

	it('parses XMP GPS coordinates', () => {
		expect(xmpCoordinate('51,30.45N')).toBeCloseTo(51.5075, 4);
		expect(xmpCoordinate('0,7.5W')).toBeCloseTo(-0.125, 4);
		expect(xmpCoordinate('37,46,29.64N')).toBeCloseTo(37.7749, 4);
		expect(xmpCoordinate('nonsense')).toBeUndefined();
	});
});

describe('HEIC and AVIF', () => {
	const file = (brands: string[]) =>
		buildHeif({
			brands,
			items: [
				{ id: 1, type: 'hvc1', props: [ispe(64, 48)] },
				{ id: 2, type: 'Exif', data: concatBytes([u32(0), buildTiff(PHOTO)]) },
			],
		});

	it('removes EXIF and reports what it said', () => {
		const photo = concatBytes([file(['heic', 'mif1']), box('uuid', text('claims'))]);
		const result = stripMetadata(photo, KEEP);
		expect(result.format).toBe('heic');
		expect(result.removed.map((r) => r.split(' · ')[0])).toEqual([
			'EXIF',
			'Vendor data or content credentials',
		]);
		expect(result.findings.some((f) => f.value.includes('iPhone 15 Pro'))).toBe(true);
		expect(contains(result.bytes, 'iPhone')).toBe(false);
		expect(result.kept).toEqual([]);
		const again = stripMetadata(result.bytes, KEEP);
		expect(again).toMatchObject({ removed: [], findings: [], bytes: result.bytes });
	});

	it('recognises AVIF', () => {
		expect(detectFormat(file(['avif', 'mif1', 'miaf']))).toBe('avif');
		expect(detectFormat(file(['mif1', 'avif']))).toBe('avif');
		expect(detectFormat(box('ftyp', text('isom')))).toBeNull();
	});
});
