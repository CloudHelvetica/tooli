import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
	createPdf,
	describePages,
	ENCRYPTED_MESSAGE,
	formatPageList,
	INVALID_MESSAGE,
	loadPdf,
	pageRuns,
	pages,
	pageSet,
	parsePageRanges,
	togglePage,
} from './pdf';

describe('parsePageRanges', () => {
	const parse = (text: string, count = 10) => parsePageRanges(text, count);

	it('reads single pages and ranges, keeping order', () => {
		expect(parse('1-3, 5').pages).toEqual([0, 1, 2, 4]);
		expect(parse('5, 1-2').pages).toEqual([4, 0, 1]);
		expect(parse('3,3').pages).toEqual([2, 2]);
	});

	it('supports open, reversed and keyword ranges', () => {
		expect(parse('8-').pages).toEqual([7, 8, 9]);
		expect(parse('-3').pages).toEqual([0, 1, 2]);
		expect(parse('5-2').pages).toEqual([4, 3, 2, 1]);
		expect(parse('last').pages).toEqual([9]);
		expect(parse('last-8').pages).toEqual([9, 8, 7]);
		expect(parse('odd', 5).pages).toEqual([0, 2, 4]);
		expect(parse('even', 5).pages).toEqual([1, 3]);
		expect(parse('all', 3).pages).toEqual([0, 1, 2]);
	});

	it('accepts spaces, semicolons, dashes with spaces and en dashes', () => {
		expect(parse('1 - 2 4;6–7').pages).toEqual([0, 1, 3, 5, 6]);
		expect(parse('  ODD ').pages).toEqual([0, 2, 4, 6, 8]);
	});

	it('returns one group per item', () => {
		expect(parse('1-3, 4-6, 7-').groups).toEqual([
			[0, 1, 2],
			[3, 4, 5],
			[6, 7, 8, 9],
		]);
	});

	it('selects nothing for empty input', () => {
		expect(parse('')).toEqual({ pages: [], groups: [] });
		expect(parse(' , ')).toEqual({ pages: [], groups: [] });
	});

	it('explains bad input', () => {
		expect(() => parse('12')).toThrow("Page 12 doesn't exist — this PDF has 10 pages.");
		expect(() => parse('2', 1)).toThrow("Page 2 doesn't exist — this PDF has 1 page.");
		expect(() => parse('0')).toThrow('Page numbers start at 1.');
		expect(() => parse('abc')).toThrow(/Couldn't read "abc"/);
		expect(() => parse('1-2-3')).toThrow(/Couldn't read "1-2-3"/);
		expect(() => parse('-')).toThrow(/Couldn't read "-"/);
		expect(() => parse('2.5')).toThrow(/Couldn't read/);
		expect(() => parse('even', 1)).toThrow('There are no even pages — this PDF has 1 page.');
	});

	it('selects unique sorted pages, or every page for an empty list', () => {
		expect(pageSet('', 3)).toEqual([0, 1, 2]);
		expect(pageSet('3, 1, 1-2', 5)).toEqual([0, 1, 2]);
		expect(() => pageSet('9', 3)).toThrow(/doesn't exist/);
	});

	it('can skip pages past the end, for one list used on PDFs of different lengths', () => {
		const skip = { skipMissing: true };
		expect(pageSet('1-3', 2, skip)).toEqual([0, 1]);
		expect(pageSet('2, 5-1, last', 3, skip)).toEqual([0, 1, 2]);
		expect(pageSet('1, 8-, 9-last', 3, skip)).toEqual([0]);
		expect(pageSet('5-1', 3, skip)).toEqual([0, 1, 2]);
		expect(pageSet('3-', 9, skip)).toEqual([2, 3, 4, 5, 6, 7, 8]);
		expect(pageSet('', 2, skip)).toEqual([0, 1]);
		expect(parsePageRanges('1-2, 4, 3', 3, skip).groups).toEqual([[0, 1], [2]]);
		expect(() => pageSet('4-6', 3, skip)).toThrow('None of these pages exist — this PDF has 3 pages.');
		expect(() => pageSet('8-', 3, skip)).toThrow('None of these pages exist');
		expect(() => pageSet('0', 3, skip)).toThrow('Page numbers start at 1.');
	});
});

describe('page descriptions', () => {
	it('compacts runs in both directions', () => {
		expect(pageRuns([0, 1, 2, 4, 7, 6, 5])).toEqual(['1-3', '5', '8-6']);
		expect(pageRuns([0, 2, 4])).toEqual(['1', '3', '5']);
		expect(pageRuns([])).toEqual([]);
	});

	it('describes pages', () => {
		expect(describePages([0, 1, 2, 4])).toBe('pages 1–3, 5');
		expect(describePages([3])).toBe('page 4');
		expect(pages(1)).toBe('1 page');
		expect(pages(2)).toBe('2 pages');
	});
});

describe('page selection by clicking', () => {
	it('appends a page or removes every copy of it, keeping order', () => {
		expect(togglePage([], 2)).toEqual([2]);
		expect(togglePage([4, 0, 1], 2)).toEqual([4, 0, 1, 2]);
		expect(togglePage([4, 0, 4, 1], 4)).toEqual([0, 1]);
	});

	it('adds or removes a whole run with Shift-click', () => {
		expect(togglePage([0], 4, 1)).toEqual([0, 1, 2, 3, 4]);
		expect(togglePage([9], 3, 6)).toEqual([9, 6, 5, 4, 3]);
		expect(togglePage([0, 1, 2, 3, 4, 5], 4, 2)).toEqual([0, 1, 5]);
		expect(togglePage([2, 3], 5, 1)).toEqual([2, 3, 1, 4, 5]);
	});

	it('formats lists for the page field and round-trips through the parser', () => {
		expect(formatPageList([0, 1, 2, 4, 7, 6])).toBe('1-3, 5, 8-7');
		expect(formatPageList([])).toBe('');
		const list = [4, 0, 1, 2, 9, 8];
		expect(parsePageRanges(formatPageList(list), 10).pages).toEqual(list);
	});
});

describe('loadPdf', () => {
	it('loads a PDF', async () => {
		const doc = await createPdf();
		doc.addPage();
		const loaded = await loadPdf(await doc.save());
		expect(loaded.getPageCount()).toBe(1);
	});

	it('does not stamp pdf-lib metadata on new documents', async () => {
		const doc = await createPdf();
		doc.addPage();
		const text = new TextDecoder('latin1').decode(await doc.save({ useObjectStreams: false }));
		expect(text).not.toMatch(/pdf-lib|Producer|CreationDate/);
	});

	it('rejects files that are not PDFs', async () => {
		await expect(loadPdf(new TextEncoder().encode('hello'))).rejects.toThrow(INVALID_MESSAGE);
		// A PDF header with nothing usable after it: pdf-lib loads it but has no page tree.
		const headerOnly = new TextEncoder().encode('%PDF-1.7\nthis is not really a pdf\n');
		await expect(loadPdf(headerOnly)).rejects.toThrow(INVALID_MESSAGE);
	});

	it('rejects encrypted PDFs', async () => {
		const doc = await PDFDocument.create();
		doc.addPage();
		// Fake an encryption dictionary: pdf-lib refuses any document whose trailer has /Encrypt.
		doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard' }));
		await expect(loadPdf(await doc.save({ useObjectStreams: false }))).rejects.toThrow(ENCRYPTED_MESSAGE);
	});
});
