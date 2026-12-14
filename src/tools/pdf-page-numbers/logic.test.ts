import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { viewPages } from '~/lib/testing/pdfjs';
import {
	addPageNumbers,
	checkOptions,
	DEFAULTS,
	describeLabels,
	describeLabelsBatch,
	formatLabel,
	planLabels,
	type NumberingOptions,
} from './logic';

const opts = (changes: Partial<NumberingOptions> = {}): NumberingOptions => ({ ...DEFAULTS, ...changes });

async function makePdf(count: number, setup?: (doc: PDFDocument) => void): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let i = 0; i < count; i++) doc.addPage([300, 400]);
	setup?.(doc);
	return doc.save();
}

describe('labels', () => {
	it('fills in the number and the total', () => {
		expect(formatLabel('Page {n} of {total}', 3, 9, 0)).toBe('Page 3 of 9');
		expect(formatLabel('ACME-{N}', 42, 99, 6)).toBe('ACME-000042');
		expect(formatLabel('Draft', 1, 1, 0)).toBe('Draft');
	});

	it('numbers the selected pages in order from the start number', () => {
		const labels = planLabels([1, 2, 3], opts({ format: '{n}/{total}', start: 1 }));
		expect(labels.map((l) => [l.index, l.text])).toEqual([
			[1, '1/3'],
			[2, '2/3'],
			[3, '3/3'],
		]);
		expect(planLabels([0, 1], opts({ start: 5 })).map((l) => l.text)).toEqual(['5', '6']);
	});

	it('mirrors left and right on even pages', () => {
		const labels = planLabels([0, 1, 2, 3], opts({ position: 'bottom-right', mirror: true }));
		expect(labels.map((l) => l.align)).toEqual(['right', 'left', 'right', 'left']);
		const centred = planLabels([0, 1], opts({ position: 'top-center', mirror: true }));
		expect(centred.map((l) => [l.edge, l.align])).toEqual([
			['top', 'center'],
			['top', 'center'],
		]);
	});

	it('describes the plan', () => {
		expect(describeLabels(planLabels([0, 1, 2], opts()), 3)).toBe('Numbers all 3 pages, from “1” to “3”.');
		expect(describeLabels(planLabels([1, 2, 3], opts({ format: 'Page {n}' })), 9)).toBe(
			'Numbers pages 2–4, from “Page 1” to “Page 3”.',
		);
		expect(describeLabels(planLabels([4], opts()), 9)).toBe('Numbers page 5, with “1”.');
		expect(describeLabelsBatch('', 1, 3)).toBe('Numbers every page of 3 PDFs, each starting at 1.');
		expect(describeLabelsBatch(' 2- ', 7, 2)).toBe('Numbers pages 2- of each of 2 PDFs, each starting at 7.');
	});

	it('rejects unusable options', () => {
		expect(() => checkOptions(opts({ format: ' ' }))).toThrow(/Enter the text/);
		expect(() => checkOptions(opts({ start: -1 }))).toThrow(/whole number from 0/);
		expect(() => checkOptions(opts({ start: 1.5 }))).toThrow(/whole number from 0/);
		expect(() => checkOptions(opts({ size: 0 }))).toThrow(/font size/);
		expect(() => checkOptions(opts({ size: NaN }))).toThrow(/font size/);
		expect(() => checkOptions(opts({ margin: -3 }))).toThrow(/margin/);
		expect(() => checkOptions(opts({ position: 'middle' as never }))).toThrow(/where/);
	});
});

describe('addPageNumbers', () => {
	it('writes each number at the chosen position', async () => {
		const out = await addPageNumbers(await makePdf(3), [0, 1, 2], opts({ format: 'Page {n} of {total}' }));
		const view = await viewPages(out);
		expect(view.map((p) => p.items.map((i) => i.str))).toEqual([
			['Page 1 of 3'],
			['Page 2 of 3'],
			['Page 3 of 3'],
		]);
		const item = view[0]!.items[0]!;
		expect(item.y).toBe(24);
		expect(item.size).toBe(10);
		// Centred: the text's middle is the page's middle.
		expect(item.x + item.width / 2).toBeCloseTo(150, 0);
	});

	it('puts numbers on the edge of the page as displayed, upright, on turned and cropped pages', async () => {
		const bytes = await makePdf(2, (doc) => {
			doc.getPage(0).setRotation(degrees(90));
			doc.getPage(1).setCropBox(50, 50, 200, 300);
		});
		const out = await addPageNumbers(bytes, [0, 1], opts({ position: 'top-right', margin: 20, size: 12 }));
		const [turned, cropped] = await viewPages(out);
		expect([turned!.width, turned!.height]).toEqual([400, 300]);
		const a = turned!.items[0]!;
		expect(a.angle).toBe(0);
		expect(a.x + a.width).toBeCloseTo(400 - 20, 0);
		expect(a.y).toBeGreaterThan(300 - 20 - 12);
		expect(a.y).toBeLessThan(300 - 20);
		const b = cropped!.items[0]!;
		expect([cropped!.width, cropped!.height]).toEqual([200, 300]);
		expect(b.x + b.width).toBeCloseTo(200 - 20, 0);
	});

	it('leaves pages that are not selected, and the rest of the document, alone', async () => {
		const bytes = await makePdf(3, (doc) => doc.setTitle('Keep me'));
		const out = await addPageNumbers(bytes, [2], opts({ start: 7 }));
		const view = await viewPages(out);
		expect(view.map((p) => p.items.map((i) => i.str))).toEqual([[], [], ['7']]);
		expect((await PDFDocument.load(out)).getTitle()).toBe('Keep me');
	});

	it('explains text the built-in fonts cannot draw', async () => {
		await expect(addPageNumbers(await makePdf(1), [0], opts({ format: '第{n}页' }))).rejects.toThrow(
			/The page number text has characters .*第 页/,
		);
	});
});
