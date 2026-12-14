import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createPdf } from '~/lib/pdf';
import { toViewSpace, viewSize, type PageFrame } from '~/lib/pdf-stamp';
import { viewPages, withPdfJs } from '~/lib/testing/pdfjs';
import {
	commonMargins,
	contentBounds,
	cropBox,
	describePlans,
	formatSize,
	placement,
	resizePdf,
	resultView,
	SHEETS,
	sheetFor,
	toPoints,
	trimMargins,
	type Margins,
	type ResizeOptions,
} from './logic';

const ROTATIONS = [0, 90, 180, 270] as const;
const A4: ResizeOptions = { paper: SHEETS.a4, orientation: 'auto', margin: 0, enlarge: true };
/** Where "A" and "B" are drawn, in user space. */
const MARKS = { A: [50, 60], B: [200, 300] } as const;

interface Sample {
	media?: [number, number, number, number];
	crop?: [number, number, number, number];
	trim?: [number, number, number, number];
	rotation?: number;
	/** Add a link (with a destination on this page) and a bookmark to this page. */
	links?: boolean;
}

/** A 300 × 400 pt page with "A" and "B" at known places. */
async function samplePdf({ media = [0, 0, 300, 400], crop, trim, rotation = 0, links }: Sample = {}) {
	const doc = await createPdf();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const page = doc.addPage([media[2] - media[0], media[3] - media[1]]);
	page.setMediaBox(media[0], media[1], media[2] - media[0], media[3] - media[1]);
	for (const [text, [x, y]] of Object.entries(MARKS)) page.drawText(text, { x, y, size: 10, font });
	if (crop) page.setCropBox(crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]);
	if (trim) page.setTrimBox(trim[0], trim[1], trim[2] - trim[0], trim[3] - trim[1]);
	if (rotation) page.setRotation(degrees(rotation));
	if (links) {
		const ctx = doc.context;
		const dest = () => ctx.obj([page.ref, PDFName.of('XYZ'), 100, 250, 0]);
		const link = ctx.register(
			ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 50, 120, 80], Dest: dest(), P: page.ref }),
		);
		const ink = ctx.register(
			ctx.obj({
				Type: 'Annot',
				Subtype: 'Ink',
				Rect: [100, 100, 150, 150],
				InkList: [[100, 100, 150, 150]],
				P: page.ref,
			}),
		);
		page.node.set(PDFName.of('Annots'), ctx.obj([link, ink]));
		const outlines = ctx.register(ctx.obj({ Type: 'Outlines', Count: 1 }));
		const item = ctx.register(ctx.obj({ Title: 'Here', Parent: outlines, Dest: dest() }));
		const root = ctx.lookup(outlines, PDFDict);
		root.set(PDFName.of('First'), item);
		root.set(PDFName.of('Last'), item);
		doc.catalog.set(PDFName.of('Outlines'), outlines);
	}
	const frame: PageFrame = {
		x: crop?.[0] ?? media[0],
		y: crop?.[1] ?? media[1],
		width: (crop?.[2] ?? media[2]) - (crop?.[0] ?? media[0]),
		height: (crop?.[3] ?? media[3]) - (crop?.[1] ?? media[1]),
		rotation: rotation as PageFrame['rotation'],
	};
	return { bytes: await doc.save(), frame };
}

/** Displayed positions of A and B (baseline start), from pdf.js. */
async function marks(bytes: Uint8Array) {
	const [page] = await viewPages(bytes);
	// pdf.js leaves out text outside the visible page, so a mark can be missing.
	const at = (text: string) => {
		const item = page!.items.find((i) => i.str === text);
		return item ? { x: item.x, y: item.y, size: item.size } : { x: NaN, y: NaN, size: NaN };
	};
	return { width: page!.width, height: page!.height, A: at('A'), B: at('B') };
}

/** Where a user-space point of the original shows on the displayed page. */
const viewOf = (frame: PageFrame, [x, y]: readonly [number, number]) => toViewSpace(frame, x, y);

describe('cropping', () => {
	const margins: Margins = { top: 20, right: 10, bottom: 30, left: 40 };

	it.each(ROTATIONS)('cuts margins from the page as displayed (rotated %i°)', async (rotation) => {
		const { bytes, frame } = await samplePdf({ rotation });
		const before = await marks(bytes);
		const view = viewSize(frame);
		expect(before.A.x).toBeCloseTo(viewOf(frame, MARKS.A).x, 1);

		const out = await resizePdf(bytes, [{ crop: margins }]);
		const after = await marks(out);
		expect(after.width).toBeCloseTo(view.width - 50, 1);
		expect(after.height).toBeCloseTo(view.height - 50, 1);
		for (const key of ['A', 'B'] as const) {
			expect(after[key].x).toBeCloseTo(before[key].x - margins.left, 1);
			expect(after[key].y).toBeCloseTo(before[key].y - margins.bottom, 1);
		}
		// Nothing is deleted: the MediaBox is unchanged.
		const doc = await PDFDocument.load(out);
		expect(doc.getPage(0).getMediaBox()).toEqual({ x: 0, y: 0, width: 300, height: 400 });
	});

	it('crops what is already visible, and narrows the TrimBox to match', async () => {
		const { bytes, frame } = await samplePdf({
			media: [-10, -20, 290, 380],
			crop: [10, 0, 280, 370],
			trim: [15, 5, 275, 365],
			rotation: 90,
		});
		const before = await marks(bytes);
		const view = viewSize(frame);
		const out = await resizePdf(bytes, [{ crop: margins }]);
		const after = await marks(out);
		expect(after.width).toBeCloseTo(view.width - 50, 1);
		expect(after.height).toBeCloseTo(view.height - 50, 1);
		expect(after.A.x).toBeCloseTo(before.A.x - margins.left, 1);
		expect(after.A.y).toBeCloseTo(before.A.y - margins.bottom, 1);
		const page = (await PDFDocument.load(out)).getPage(0);
		const crop = page.getCropBox();
		const trim = page.getTrimBox();
		expect(trim.x).toBeGreaterThanOrEqual(crop.x);
		expect(trim.y).toBeGreaterThanOrEqual(crop.y);
		expect(trim.x + trim.width).toBeLessThanOrEqual(crop.x + crop.width + 1e-6);
		expect(trim.y + trim.height).toBeLessThanOrEqual(crop.y + crop.height + 1e-6);
		// Displayed left of a page turned 90° is user-space bottom: 40 pt cut from y = 0.
		expect(crop.y).toBeCloseTo(40, 3);
	});

	it('refuses margins bigger than the page', async () => {
		const { bytes } = await samplePdf();
		await expect(resizePdf(bytes, [{ crop: { top: 200, right: 0, bottom: 200, left: 0 } }])).rejects.toThrow(
			'The margins are bigger than page 1 (106 × 141 mm).',
		);
		await expect(resizePdf(bytes, [{ crop: { top: -1, right: 0, bottom: 0, left: 0 } }])).rejects.toThrow(
			'0 or more',
		);
		await expect(resizePdf(bytes, [undefined])).rejects.toThrow('Nothing to change');
	});
});

describe('resizing', () => {
	it.each(ROTATIONS)('scales and centres the content on the new paper (rotated %i°)', async (rotation) => {
		const { bytes, frame } = await samplePdf({ rotation });
		const view = viewSize(frame);
		const { sheet, scale, content } = placement(view, A4);
		const out = await resizePdf(bytes, [{ resize: A4 }]);
		const after = await marks(out);
		// Pages shown upright stay portrait; pages turned sideways go on landscape A4.
		const landscape = rotation % 180 !== 0;
		expect(after.width).toBeCloseTo(landscape ? 841.89 : 595.28, 1);
		expect(after.height).toBeCloseTo(landscape ? 595.28 : 841.89, 1);
		expect(sheet).toEqual({ width: after.width, height: after.height });
		for (const key of ['A', 'B'] as const) {
			const v = viewOf(frame, MARKS[key]);
			expect(after[key].x).toBeCloseTo(content.x + v.x * scale, 1);
			expect(after[key].y).toBeCloseTo(content.y + v.y * scale, 1);
			expect(after[key].size).toBeCloseTo(10 * scale, 1);
		}
		// The page keeps its rotation; the sheet is laid out to match.
		const page = (await PDFDocument.load(out)).getPage(0);
		expect(page.getRotation().angle).toBe(rotation);
	});

	it('forces an orientation, keeps margins and can leave small pages at their size', async () => {
		const { bytes, frame } = await samplePdf();
		const options: ResizeOptions = {
			...A4,
			orientation: 'landscape',
			margin: toPoints(20, 'mm'),
			enlarge: false,
		};
		const out = await resizePdf(bytes, [{ resize: options }]);
		const after = await marks(out);
		expect([after.width, after.height]).toEqual([841.89, 595.28]);
		// 300 × 400 fits within landscape A4 less 20 mm margins, so it isn't enlarged: just centred.
		const v = viewOf(frame, MARKS.A);
		expect(after.A.size).toBeCloseTo(10, 1);
		expect(after.A.x).toBeCloseTo((841.89 - 300) / 2 + v.x, 1);
		expect(after.A.y).toBeCloseTo((595.28 - 400) / 2 + v.y, 1);

		const enlarged = await marks(await resizePdf(bytes, [{ resize: { ...options, enlarge: true } }]));
		const scale = (595.28 - 2 * toPoints(20, 'mm')) / 400;
		expect(enlarged.A.size).toBeCloseTo(10 * scale, 1);
		expect(enlarged.A.y).toBeCloseTo(toPoints(20, 'mm') + v.y * scale, 1);
	});

	it.each([0, 90])('moves links, ink and bookmarks with the content (rotated %i°)', async (rotation) => {
		const { bytes, frame } = await samplePdf({ rotation, links: true });
		const view = viewSize(frame);
		const options: ResizeOptions = { ...SHEETS_LETTER, margin: 36 };
		const { sheet, scale, content } = placement(view, options);
		const out = await resizePdf(bytes, [{ resize: options }]);
		const toView = (x: number, y: number) => {
			const v = viewOf(frame, [x, y]);
			// Top-left origin, as pdf.js viewports give.
			return [content.x + v.x * scale, sheet.height - (content.y + v.y * scale)];
		};
		await withPdfJs(out, async (doc) => {
			const page = await doc.getPage(1);
			const viewport = page.getViewport({ scale: 1 });
			const annots = await page.getAnnotations();
			const link = annots.find((a) => a.subtype === 'Link')!;
			const [lx, ly, lx2, ly2] = link.rect as number[];
			const [x1, y1] = viewport.convertToViewportPoint(lx!, ly!) as number[];
			const [x2, y2] = viewport.convertToViewportPoint(lx2!, ly2!) as number[];
			const [ex1, ey1] = toView(40, 50);
			const [ex2, ey2] = toView(120, 80);
			expect(Math.min(x1!, x2!)).toBeCloseTo(Math.min(ex1!, ex2!), 1);
			expect(Math.max(y1!, y2!)).toBeCloseTo(Math.max(ey1!, ey2!), 1);
			expect(Math.abs(x2! - x1!)).toBeCloseTo(Math.abs(ex2! - ex1!), 1);
			// The link's own destination and the bookmark point at the same spot, moved.
			const [, , left, top] = link.dest as [unknown, unknown, number, number];
			const [dx, dy] = viewport.convertToViewportPoint(left, top) as number[];
			const [ex, ey] = toView(100, 250);
			expect(dx).toBeCloseTo(ex!, 1);
			expect(dy).toBeCloseTo(ey!, 1);
			const [bookmark] = (await doc.getOutline())!;
			const [, , bl, bt] = bookmark!.dest as [unknown, unknown, number, number];
			expect([bl, bt]).toEqual([left, top]);
			const ink = annots.find((a) => a.subtype === 'Ink')!;
			// pdf.js gives each ink path as a flat list of x, y pairs.
			const [px, py] = ink.inkLists[0] as number[];
			const [ix, iy] = viewport.convertToViewportPoint(px!, py!) as number[];
			const [eix, eiy] = toView(100, 100);
			expect(ix).toBeCloseTo(eix!, 1);
			expect(iy).toBeCloseTo(eiy!, 1);
		});
	});

	it('crops and then resizes, clipping what was cropped away', async () => {
		const { bytes, frame } = await samplePdf({ rotation: 270 });
		const crop: Margins = { top: 0, right: 0, bottom: 0, left: 100 };
		const options: ResizeOptions = { ...A4, orientation: 'portrait' };
		const view = viewSize(frame);
		const result = resultView(view, { crop, resize: options });
		const out = await resizePdf(bytes, [{ crop, resize: options }]);
		const after = await marks(out);
		expect([after.width, after.height]).toEqual([595.28, 841.89]);
		const v = viewOf(frame, MARKS.A);
		expect(after.A.x).toBeCloseTo(result.target.x + (v.x - result.source.x) * result.scale, 1);
		expect(after.A.y).toBeCloseTo(result.target.y + (v.y - result.source.y) * result.scale, 1);
		// The content is clipped to the cropped area, and nothing else is left to crop.
		const doc = await PDFDocument.load(out);
		const contents = doc.getPage(0).node.lookup(PDFName.of('Contents'), PDFArray);
		expect(contents.size()).toBe(3);
		expect(doc.getPage(0).node.get(PDFName.of('CropBox'))).toBeUndefined();
	});

	it('refuses a margin that leaves no room', async () => {
		const { bytes } = await samplePdf();
		await expect(resizePdf(bytes, [{ resize: { ...A4, margin: 300 } }])).rejects.toThrow('no room');
	});
});

const SHEETS_LETTER: ResizeOptions = { paper: SHEETS.letter, orientation: 'auto', margin: 0, enlarge: true };

describe('geometry helpers', () => {
	it('chooses the sheet orientation', () => {
		expect(sheetFor({ width: 100, height: 50 }, A4)).toEqual({ width: 841.89, height: 595.28 });
		expect(sheetFor({ width: 100, height: 150 }, A4)).toEqual({ width: 595.28, height: 841.89 });
		expect(sheetFor({ width: 100, height: 150 }, { ...A4, orientation: 'landscape' })).toEqual({
			width: 841.89,
			height: 595.28,
		});
	});

	it('describes the result of a plan for the preview', () => {
		expect(cropBox({ width: 300, height: 400 }, { top: 10, right: 20, bottom: 30, left: 40 })).toEqual({
			x: 40,
			y: 30,
			width: 240,
			height: 360,
		});
		const view = resultView(
			{ width: 300, height: 400 },
			{ crop: { top: 0, right: 0, bottom: 0, left: 100 } },
		);
		expect(view).toEqual({
			sheet: { width: 200, height: 400 },
			source: { x: 100, y: 0, width: 200, height: 400 },
			target: { x: 0, y: 0, width: 200, height: 400 },
			scale: 1,
		});
	});

	it('finds the inked part of a render', () => {
		const width = 20;
		const height = 10;
		const rgba = new Uint8Array(width * height * 4).fill(255);
		expect(contentBounds(rgba, width, height)).toBeUndefined();
		const ink = (x: number, y: number, value = 0) =>
			rgba.set([value, value, value, 255], (y * width + x) * 4);
		ink(3, 2);
		ink(15, 7, 200);
		// Near-white specks and transparent pixels don't count.
		ink(19, 9, 250);
		rgba.set([0, 0, 0, 0], (0 * width + 0) * 4);
		expect(contentBounds(rgba, width, height)).toEqual({ left: 3, top: 2, right: 16, bottom: 8 });
	});

	it('turns content bounds into margins with padding', () => {
		const margins = trimMargins(
			{ left: 10, top: 20, right: 90, bottom: 180 },
			{ width: 100, height: 200 },
			{ width: 300, height: 400 },
			5,
		);
		expect(margins).toEqual({ left: 25, right: 25, top: 35, bottom: 35 });
		expect(
			trimMargins(
				{ left: 0, top: 0, right: 100, bottom: 200 },
				{ width: 100, height: 200 },
				{ width: 300, height: 400 },
				5,
			),
		).toEqual({
			left: 0,
			right: 0,
			top: 0,
			bottom: 0,
		});
		expect(commonMargins([margins, { left: 5, right: 50, top: 40, bottom: 0 }])).toEqual({
			left: 5,
			right: 25,
			top: 35,
			bottom: 0,
		});
	});

	it('describes plans and lengths', () => {
		const crop = { top: 1, right: 0, bottom: 0, left: 0 };
		expect(describePlans([{ crop }, undefined], 'A4')).toBe('Crops 1 page.');
		expect(describePlans([{ crop, resize: A4 }, { resize: A4 }], 'A4')).toBe(
			'Crops 1 page and puts all 2 pages on A4.',
		);
		expect(describePlans([{ resize: A4 }], 'A4')).toBe('Puts the page on A4.');
		expect(describePlans([undefined], 'A4')).toMatch(/^Nothing to change/);
		expect(formatSize(SHEETS.a4, 'mm')).toBe('210 × 297 mm');
		expect(formatSize(SHEETS.letter, 'in')).toBe('8.50 × 11.00″');
	});
});
