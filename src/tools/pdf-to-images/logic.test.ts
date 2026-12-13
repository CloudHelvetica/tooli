import { describe, expect, it } from 'vitest';
import { buildJpeg, buildPng, JFIF_APP0 } from '~/lib/testing/images';
import { crc32 } from '~/lib/zip';
import { describeExport, exportList, imageName, planImage, setImageDpi } from './logic';

const A4 = { width: 595.276, height: 841.89 };
const A0 = { width: 2383.94, height: 3370.39 };

describe('pdf-to-images', () => {
	it('sizes pages by resolution', () => {
		expect(planImage(A4, 72)).toMatchObject({ width: 596, height: 842, dpi: 72 });
		expect(planImage(A4, 150)).toMatchObject({ width: 1241, height: 1754, dpi: 150 });
		expect(planImage(A4, 300)).toMatchObject({ width: 2481, height: 3508, dpi: 300 });
	});

	it('lowers the resolution of pages too big for a canvas', () => {
		const plan = planImage(A0, 300);
		expect(plan.width * plan.height).toBeLessThanOrEqual(4096 * 4096);
		expect(plan.dpi).toBeLessThan(300);
		expect(plan.dpi).toBeGreaterThan(100);
		expect(planImage({ width: 14400, height: 100 }, 600).width).toBeLessThanOrEqual(16384);
	});

	it('exports listed pages once each, in order, or all pages', () => {
		expect(exportList([], 3)).toEqual([0, 1, 2]);
		expect(exportList([4, 1, 4, 2], 6)).toEqual([4, 1, 2]);
	});

	it('names files so they sort by page', () => {
		expect(imageName('report', 2, 12, 'png')).toBe('report-page-03.png');
		expect(imageName('report', 0, 9, 'jpeg')).toBe('report-page-1.jpg');
		expect(imageName('', 99, 100, 'png')).toBe('document-page-100.png');
	});

	it('describes the output, including pages made smaller', () => {
		expect(describeExport([A4, A4], [0, 1], 150, 'png')).toBe('2 PNG images, 1241 × 1754 px');
		expect(describeExport([A4, A0], [1], 72, 'jpeg')).toBe('1 JPEG image, 2384 × 3371 px');
		const mixed = describeExport([A4, A0, A0], [0, 1, 2], 300, 'png');
		expect(mixed).toMatch(
			/^3 PNG images, up to \d+ × \d+ px\nPages 2–3 are too big for 300 DPI in a browser, so they are saved at lower resolutions \(as low as \d+ DPI\)\.$/,
		);
		expect(describeExport([A0], [0], 600, 'png')).toMatch(
			/\nPage 1 is too big for 600 DPI in a browser, so it is saved at \d+ DPI\.$/,
		);
		expect(describeExport([A0, A0], [0, 1], 600, 'png')).toMatch(/\nAll 2 pages are too big/);
	});

	it('records the resolution in PNG and JPEG files', () => {
		const png = setImageDpi(buildPng([]), 'png', 300);
		const at = png.findIndex((_, i) => String.fromCharCode(...png.subarray(i, i + 4)) === 'pHYs');
		expect(at).toBe(37);
		const view = new DataView(png.buffer, png.byteOffset);
		expect(view.getUint32(at - 4)).toBe(9);
		expect(view.getUint32(at + 4)).toBe(11811);
		expect(png[at + 12]).toBe(1);
		expect(view.getUint32(at + 13)).toBe(crc32(png.subarray(at, at + 13)));

		const withJfif = setImageDpi(buildJpeg([JFIF_APP0]), 'jpeg', 150);
		expect([
			withJfif[13],
			(withJfif[14]! << 8) | withJfif[15]!,
			(withJfif[16]! << 8) | withJfif[17]!,
		]).toEqual([1, 150, 150]);
		const bare = buildJpeg([]);
		const added = setImageDpi(bare, 'jpeg', 72);
		expect(added.length).toBe(bare.length + 18);
		expect(String.fromCharCode(...added.subarray(6, 10))).toBe('JFIF');
		expect([added[13], added[15], added[17]]).toEqual([1, 72, 72]);
		expect(setImageDpi(new Uint8Array([1, 2, 3]), 'png', 72)).toEqual(new Uint8Array([1, 2, 3]));
	});
});
