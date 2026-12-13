import { describe, expect, it } from 'vitest';
import { auxiliaryNames, formatExifDate, listJoin, outputNames, removedSummary } from './logic';

describe('outputNames', () => {
	it('swaps the extension for a single image', () => {
		expect(outputNames('IMG_0042.HEIC', 1, 'jpeg')).toEqual(['IMG_0042.jpg']);
		expect(outputNames('photo.heif', 1, 'png')).toEqual(['photo.png']);
	});

	it('numbers the images of a multi-image file', () => {
		expect(outputNames('burst.heic', 3, 'webp')).toEqual(['burst-1.webp', 'burst-2.webp', 'burst-3.webp']);
	});
});

describe('formatExifDate', () => {
	it('formats EXIF dates and passes anything else through', () => {
		expect(formatExifDate('2026:07:14 10:22:33')).toBe('2026-07-14 10:22');
		expect(formatExifDate('yesterday')).toBe('yesterday');
	});
});

describe('auxiliaryNames', () => {
	it('names depth maps and gain maps, skipping alpha (merged into the output)', () => {
		expect(
			auxiliaryNames([
				'urn:mpeg:hevc:2015:auxid:1',
				'urn:mpeg:mpegB:cicp:systems:auxiliary:alpha',
				'urn:mpeg:hevc:2015:auxid:2',
				'urn:com:apple:photo:2020:aux:hdrgainmap',
				'urn:com:apple:photo:2019:aux:semanticskinmatte',
				'something:else',
			]),
		).toEqual(['depth map', 'HDR gain map', 'portrait matte', 'auxiliary image']);
	});
});

describe('removedSummary', () => {
	const none = { auxiliary: [], thumbnails: 0, xmp: false, exif: undefined };

	it('reports the location separately from other details', () => {
		const summary = removedSummary(
			{ ...none, exif: new Uint8Array(8), thumbnails: 1, auxiliary: ['urn:mpeg:hevc:2015:auxid:2'] },
			{
				location: { latitude: 47.3751389, longitude: 8.5361806 },
				camera: 'Apple iPhone 15 Pro',
				date: '2026:07:14 10:22:33',
			},
		);
		expect(summary.location).toBe('47.37514, 8.53618');
		expect(summary.other).toEqual([
			'camera (Apple iPhone 15 Pro)',
			'date taken (2026-07-14 10:22)',
			'a thumbnail',
			'the depth map',
		]);
	});

	it('mentions EXIF it could not summarise, and XMP', () => {
		expect(removedSummary({ ...none, exif: new Uint8Array(8), xmp: true }, {}).other).toEqual([
			'EXIF data',
			'XMP metadata',
		]);
		expect(removedSummary(none, {})).toEqual({ location: undefined, other: [] });
	});
});

describe('listJoin', () => {
	it('joins with commas and "and"', () => {
		expect(listJoin([])).toBe('');
		expect(listJoin(['a'])).toBe('a');
		expect(listJoin(['a', 'b'])).toBe('a and b');
		expect(listJoin(['a', 'b', 'c'])).toBe('a, b and c');
	});
});
