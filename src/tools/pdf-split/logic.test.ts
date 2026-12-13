import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { describePlan, partLabel, planSplit, splitPdf } from './logic';

const plan = (mode: Parameters<typeof planSplit>[0], text: string, count = 10, every?: number) =>
	planSplit(mode, text, count, every).map((p) => p.pages.map((i) => i + 1));

describe('planSplit', () => {
	it('extracts pages in the order listed', () => {
		expect(plan('extract', '3, 1-2')).toEqual([[3, 1, 2]]);
		expect(planSplit('extract', '1-3', 10)[0]!.label).toBe('p1-3');
	});

	it('removes pages', () => {
		expect(plan('remove', '2, 4-9')).toEqual([[1, 3, 10]]);
		expect(() => plan('remove', '1-', 10)).toThrow('That would remove every page.');
	});

	it('makes one file per range', () => {
		expect(plan('ranges', '1-3, 4-6, 7-')).toEqual([
			[1, 2, 3],
			[4, 5, 6],
			[7, 8, 9, 10],
		]);
	});

	it('makes one file per page, optionally limited to a list', () => {
		expect(plan('each', '', 3)).toEqual([[1], [2], [3]]);
		expect(plan('each', 'odd', 5)).toEqual([[1], [3], [5]]);
	});

	it('splits every N pages', () => {
		expect(plan('every', '', 7, 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
		expect(plan('every', '', 2, 5)).toEqual([[1, 2]]);
		expect(() => plan('every', '', 5, 0)).toThrow(/how many pages/);
		expect(() => plan('every', '', 5, 1.5)).toThrow(/how many pages/);
		expect(plan('every', '99, nonsense', 4, 2)).toEqual([
			[1, 2],
			[3, 4],
		]);
	});

	it('asks for pages when the list is empty', () => {
		expect(() => plan('extract', '')).toThrow(/List the pages to keep/);
		expect(() => plan('remove', ' ')).toThrow(/List the pages to remove/);
		expect(() => plan('ranges', '')).toThrow(/one range per file/);
	});

	it('passes on range errors', () => {
		expect(() => plan('extract', '11')).toThrow("Page 11 doesn't exist — this PDF has 10 pages.");
	});
});

describe('labels and descriptions', () => {
	it('labels parts for file names', () => {
		expect(partLabel([0, 1, 2, 6], 0)).toBe('p1-3_7');
		expect(partLabel([4], 0)).toBe('p5');
		expect(partLabel([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20], 3)).toBe('part-4');
	});

	it('describes a plan', () => {
		expect(describePlan(planSplit('ranges', '1-3, 4-6, 7-', 10))).toBe('3 files: pages 1–3; 4–6; 7–10');
		expect(describePlan(planSplit('extract', '5, 1-2', 10))).toBe('1 file with 3 pages: pages 5, 1–2');
		expect(describePlan(planSplit('each', '', 8))).toBe('8 files: pages 1; 2; 3; 4; 5; 6, … (2 more)');
	});
});

describe('splitPdf', () => {
	it('builds one PDF per part with the right pages', async () => {
		const doc = await PDFDocument.create();
		for (let w = 101; w <= 105; w++) doc.addPage([w, 500]);
		doc.setAuthor('Someone');
		const outputs = await splitPdf(await doc.save(), planSplit('ranges', '5-4, 1', 5));
		const widths = await Promise.all(
			outputs.map(async (o) => (await PDFDocument.load(o)).getPages().map((p) => p.getWidth())),
		);
		expect(widths).toEqual([[105, 104], [101]]);
		expect(new TextDecoder('latin1').decode(outputs[0])).not.toContain('Someone');
	});
});
