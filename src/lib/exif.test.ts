import { describe, expect, it } from 'vitest';
import {
	exifApp1Segment,
	getTag,
	jpegOrientation,
	orientationOf,
	orientationOnlyTiff,
	parseTiff,
	pngOrientation,
	TAG,
	unwrapExif,
} from './exif';
import {
	buildJpeg,
	buildPng,
	buildTiff,
	JFIF_APP0,
	jpegApp1Exif,
	jpegSegment,
	pngChunk,
} from './testing/images';

const sample = (littleEndian: boolean) =>
	buildTiff({
		littleEndian,
		image: [
			{ tag: 0x010f, type: 'ascii', value: 'Canon' },
			{ tag: 0x0110, type: 'ascii', value: 'Canon EOS R5' },
			{ tag: TAG.Orientation, type: 'short', value: [6] },
		],
		exif: [
			{ tag: 0x9003, type: 'ascii', value: '2024:05:17 13:45:30' },
			{ tag: 0x829a, type: 'rational', value: [1, 250] },
			{ tag: 0x927c, type: 'undefined', value: new Uint8Array(40) },
		],
		gps: [
			{ tag: 1, type: 'ascii', value: 'N' },
			{ tag: 2, type: 'rational', value: [37, 1, 46, 1, 2964, 100] },
		],
		thumbnail: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
	});

describe('parseTiff', () => {
	for (const little of [false, true]) {
		it(`reads IFD0, Exif, GPS and the thumbnail (${little ? 'little' : 'big'}-endian)`, () => {
			const exif = parseTiff(sample(little));
			expect(getTag(exif, 'image', 0x010f)).toBe('Canon');
			expect(getTag(exif, 'image', 0x0110)).toBe('Canon EOS R5');
			expect(orientationOf(exif)).toBe(6);
			expect(getTag(exif, 'exif', 0x9003)).toBe('2024:05:17 13:45:30');
			expect(getTag(exif, 'exif', 0x829a)).toBeCloseTo(0.004);
			expect(getTag(exif, 'exif', 0x927c)).toBeInstanceOf(Uint8Array);
			expect(getTag(exif, 'gps', 1)).toBe('N');
			expect(getTag(exif, 'gps', 2)).toEqual([37, 46, 29.64]);
			expect([...exif.thumbnail!]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
		});
	}

	it('rejects data without a TIFF header', () => {
		expect(() => parseTiff(new Uint8Array(4))).toThrow(/too short/);
		expect(() => parseTiff(new Uint8Array(8))).toThrow(/no TIFF header/);
		expect(() => parseTiff(new Uint8Array([0x4d, 0x4d, 0, 41, 0, 0, 0, 8]))).toThrow(/invalid/);
	});

	it('survives out-of-range offsets and IFD loops', () => {
		const loop = new Uint8Array([
			0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 8, 0, 0, 0, 8,
		]);
		expect(parseTiff(loop).tags).toHaveLength(1);
		const bad = sample(false);
		new DataView(bad.buffer).setUint32(4, 99999);
		expect(parseTiff(bad).tags).toEqual([]);
	});
});

describe('orientation helpers', () => {
	it('writes a minimal orientation-only EXIF block', () => {
		const exif = parseTiff(orientationOnlyTiff(8));
		expect(exif.tags).toHaveLength(1);
		expect(orientationOf(exif)).toBe(8);
	});

	it('wraps and unwraps the Exif header', () => {
		const segment = exifApp1Segment(orientationOnlyTiff(3));
		expect([...segment.subarray(0, 4)]).toEqual([0xff, 0xe1, 0, 34]);
		expect(orientationOf(parseTiff(unwrapExif(segment.subarray(4))))).toBe(3);
	});

	it('reads the orientation of a JPEG', () => {
		expect(jpegOrientation(buildJpeg([JFIF_APP0, jpegApp1Exif(sample(true))]))).toBe(6);
		expect(jpegOrientation(buildJpeg([JFIF_APP0]))).toBe(1);
		expect(jpegOrientation(buildJpeg([jpegSegment(0xe1, 'Exif\0\0garbage')]))).toBe(1);
		expect(jpegOrientation(new Uint8Array([1, 2, 3]))).toBe(1);
	});

	it('reads the orientation of a PNG from its eXIf chunk', () => {
		expect(pngOrientation(buildPng([pngChunk('eXIf', sample(true))]))).toBe(6);
		expect(pngOrientation(buildPng([pngChunk('tEXt', 'a\0b')]))).toBe(1);
		expect(pngOrientation(buildPng([pngChunk('eXIf', 'garbage')]))).toBe(1);
		expect(pngOrientation(buildJpeg([]))).toBe(1);
	});
});
