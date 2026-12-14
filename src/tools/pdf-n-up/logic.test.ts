import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { viewPages } from '~/lib/testing/pdfjs';
import {
	cells,
	checkOptions,
	DEFAULTS,
	describeLayout,
	fitScale,
	grid,
	imposition,
	nUp,
	sheetSize,
	type NupOptions,
} from './logic';

const opts = (changes: Partial<NupOptions> = {}): NupOptions => ({ ...DEFAULTS, ...changes });
const A4 = { width: 595.28, height: 841.89 };

/** A PDF whose pages say "P1", "P2"… in the middle of the page as displayed. */
async function numbered(count: number, setup?: (doc: PDFDocument) => void): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (let i = 0; i < count; i++)
		doc.addPage([A4.width, A4.height]).drawText(`P${i + 1}`, { x: 280, y: 400, font, size: 24 });
	setup?.(doc);
	return doc.save();
}

describe('layout', () => {
	it('arranges grids for portrait and landscape sheets', () => {
		expect(grid(2, true)).toEqual({ cols: 2, rows: 1 });
		expect(grid(2, false)).toEqual({ cols: 1, rows: 2 });
		expect(grid(6, false)).toEqual({ cols: 2, rows: 3 });
		expect(grid(16, true)).toEqual({ cols: 4, rows: 4 });
	});

	it('orders cells across or down', () => {
		const sheet = { width: 200, height: 200 };
		const across = cells(sheet, 2, 2, 10, 10, 'across').map((c) => [c.x, c.y]);
		expect(across).toEqual([
			[10, 105],
			[105, 105],
			[10, 10],
			[105, 10],
		]);
		const down = cells(sheet, 2, 2, 10, 10, 'down').map((c) => [c.x, c.y]);
		expect(down).toEqual([
			[10, 105],
			[10, 10],
			[105, 105],
			[105, 10],
		]);
		expect(() => cells(sheet, 4, 4, 90, 10, 'across')).toThrow(/no room/);
	});

	it('turns the sheet the way that shows pages largest', () => {
		expect(sheetSize(opts({ layout: 2 }), A4).width).toBeCloseTo(841.89);
		expect(sheetSize(opts({ layout: 4 }), A4).width).toBeCloseTo(595.28);
		expect(sheetSize(opts({ layout: 4, orientation: 'landscape' }), A4).width).toBeCloseTo(841.89);
		expect(sheetSize(opts({ layout: 'booklet', sheet: 'letter' }), A4)).toEqual({ width: 792, height: 612 });
		expect(sheetSize(opts({ sheet: 'first', layout: 2 }), { width: 300, height: 500 })).toEqual({
			width: 500,
			height: 300,
		});
	});

	it('imposes pages, leaving the rest of the last sheet blank', () => {
		expect(imposition(5, 4)).toEqual([
			[0, 1, 2, 3],
			[4, null, null, null],
		]);
	});

	it('orders a booklet for folding', () => {
		expect(imposition(8, 'booklet')).toEqual([
			[7, 0],
			[1, 6],
			[5, 2],
			[3, 4],
		]);
		expect(imposition(5, 'booklet')).toEqual([
			[null, 0],
			[1, null],
			[null, 2],
			[3, 4],
		]);
	});

	it('describes the result', () => {
		expect(describeLayout(10, opts({ layout: 4 }), A4)).toBe(
			'10 pages on 3 sheets of A4 portrait, 4 per sheet.',
		);
		expect(describeLayout(5, opts({ layout: 'booklet' }), { width: 842, height: 595 })).toMatch(
			/^A booklet of 2 sheets \(A4 landscape, .*\), with 3 blank pages at the end\. Print double-sided, flipping on the short edge\.$/,
		);
	});

	it('rejects unusable options', () => {
		expect(() => checkOptions(opts({ layout: 3 as never }))).toThrow(/how many/);
		expect(() => checkOptions(opts({ margin: -1 }))).toThrow(/margin/);
		expect(() => checkOptions(opts({ gap: NaN }))).toThrow(/gap/);
	});
});

describe('nUp', () => {
	it('puts pages side by side, upright, in order', async () => {
		const bytes = await numbered(3, (doc) => doc.getPage(1).setRotation(degrees(90)));
		const out = await nUp(bytes, opts({ layout: 2 }));
		const sheets = await viewPages(out);
		expect(sheets).toHaveLength(2);
		expect([sheets[0]!.width, sheets[0]!.height]).toEqual([841.89, 595.28]);
		const [left, right] = sheets[0]!.items;
		expect(left).toMatchObject({ str: 'P1', angle: 0 });
		expect(left!.x).toBeLessThan(841.89 / 2);
		// The turned page appears on the sheet just as a viewer displays it on its own.
		const shown = (await viewPages(bytes))[1]!.items[0]!;
		expect(shown.angle).toBe(270);
		expect(right).toMatchObject({ str: 'P2', angle: shown.angle });
		// …and where the viewer shows it, scaled into the right-hand cell.
		const source = (await viewPages(bytes))[1]!;
		const cell = cells({ width: 841.89, height: 595.28 }, 2, 1, DEFAULTS.margin, DEFAULTS.gap, 'across')[1]!;
		const scale = fitScale(source, cell);
		const left0 = cell.x + (cell.width - source.width * scale) / 2;
		const bottom0 = cell.y + (cell.height - source.height * scale) / 2;
		expect(right!.x).toBeCloseTo(left0 + shown.x * scale, 1);
		expect(right!.y).toBeCloseTo(bottom0 + shown.y * scale, 1);
		expect(sheets[1]!.items.map((i) => i.str)).toEqual(['P3']);
	});

	it('scales and centres each page in its cell', async () => {
		const out = await nUp(await numbered(4), opts({ layout: 4, margin: 0, gap: 0 }));
		const [sheet] = await viewPages(out);
		expect(sheet!.items.map((i) => i.str)).toEqual(['P1', 'P2', 'P3', 'P4']);
		// Half size: the text sits at half its position, offset into its quarter.
		expect(sheet!.items[0]!.size).toBeCloseTo(12);
		expect(sheet!.items[0]!.x).toBeCloseTo(140, 0);
		expect(sheet!.items[3]!.x).toBeCloseTo(595.28 / 2 + 140, 0);
		expect(sheet!.items[3]!.y).toBeCloseTo(200, 0);
	});

	it('makes a booklet', async () => {
		const out = await nUp(await numbered(4), opts({ layout: 'booklet' }));
		const sides = await viewPages(out);
		expect(sides.map((s) => s.items.map((i) => i.str))).toEqual([
			['P4', 'P1'],
			['P2', 'P3'],
		]);
	});

	it('keeps filled-in form fields and copes with pages that have no content', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([400, 400]);
		const field = doc.getForm().createTextField('name');
		field.addToPage(page, { x: 50, y: 300, width: 200, height: 30 });
		field.setText('Filled in');
		doc.addPage([400, 400]);
		const out = await nUp(await doc.save(), opts({ layout: 2, border: true }));
		const [sheet] = await viewPages(out);
		expect(sheet!.items.map((i) => i.str)).toEqual(['Filled in']);
		const saved = await PDFDocument.load(out);
		expect(saved.getPageCount()).toBe(1);
	});
});
