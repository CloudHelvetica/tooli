import { StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createPdf } from '~/lib/pdf';
import { rawTextPages } from '~/lib/testing/pdfjs';
import {
	compareText,
	describeComparison,
	describeText,
	diffBoxes,
	isChanged,
	overlay,
	pageString,
	pairLabel,
	pairPages,
	pixelDiff,
	similarity,
	TINTS,
	type Bitmap,
	type PairResult,
} from './logic';

const LOREM = [
	'Quarterly report for the northern region covering sales and staffing',
	'Revenue grew in every month while costs stayed close to the budget',
	'Hiring plans for engineering support and operations teams next year',
	'Appendix with tables of monthly figures and regional breakdowns',
];

/** A PDF with one page per text (lines split on "\n"). */
async function textPdf(pages: string[]): Promise<Uint8Array> {
	const doc = await createPdf();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (const text of pages) {
		const page = doc.addPage([400, 300]);
		text.split('\n').forEach((line, i) => page.drawText(line, { x: 20, y: 260 - i * 20, size: 11, font }));
	}
	return doc.save();
}

async function texts(bytes: Uint8Array): Promise<string[]> {
	return (await rawTextPages(bytes)).map((page) => pageString(page.items));
}

function bitmap(
	width: number,
	height: number,
	fill = 255,
): Bitmap & { set: (x: number, y: number, rgb: number[]) => void } {
	const data = new Uint8ClampedArray(width * height * 4).fill(fill);
	return {
		width,
		height,
		data,
		set: (x, y, rgb) => data.set([...rgb, 255], (y * width + x) * 4),
	};
}

describe('page text', () => {
	it('keeps lines and collapses spaces', () => {
		expect(
			pageString([
				{ str: 'Hello', hasEOL: false },
				{ str: '  world ', hasEOL: true },
				{ str: '', hasEOL: true },
				{ str: 'Next\tline', hasEOL: false },
			]),
		).toBe('Hello world\nNext line');
	});

	it('measures how alike pages are', () => {
		expect(similarity('a b c', 'a b c')).toBe(1);
		expect(similarity('a b c d', 'a b x y')).toBeCloseTo(2 / 6);
		expect(similarity('', 'a')).toBe(0);
		expect(similarity('', '')).toBe(0.5);
		expect(similarity('Word, word.', 'WORD')).toBe(1);
	});
});

describe('pairPages', () => {
	it('pairs pages by content, finding inserted and deleted pages', () => {
		const a = LOREM;
		const b = [
			LOREM[0]!,
			'A completely new page about something else entirely',
			LOREM[1]!,
			`${LOREM[2]!} and more`,
		];
		expect(pairPages(a, b, 'content')).toEqual([
			{ a: 0, b: 0 },
			{ b: 1 },
			{ a: 1, b: 2 },
			{ a: 2, b: 3 },
			{ a: 3 },
		]);
	});

	it('pairs by number when asked, or when a side has no text', () => {
		expect(pairPages(['x', 'y', 'z'], ['x'], 'number')).toEqual([{ a: 0, b: 0 }, { a: 1 }, { a: 2 }]);
		// Scans: no text anywhere, so content can't guide the pairing.
		expect(pairPages(['', ''], ['', '', ''], 'content')).toEqual([{ a: 0, b: 0 }, { a: 1, b: 1 }, { b: 2 }]);
		expect(pairPages(LOREM.slice(0, 2), ['', ''], 'content')).toEqual([
			{ a: 0, b: 0 },
			{ a: 1, b: 1 },
		]);
	});

	it('handles moved pages as a removal and an addition', () => {
		const pairs = pairPages(LOREM, [LOREM[3]!, LOREM[0]!, LOREM[1]!, LOREM[2]!], 'content');
		expect(pairs).toEqual([{ b: 0 }, { a: 0, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 3 }, { a: 3 }]);
	});
});

describe('compareText', () => {
	it('counts replaced, added and removed words', () => {
		const result = compareText(
			'The quick brown fox jumps over the dog',
			'The quick red fox jumps over the lazy dog today',
		);
		expect(result).toMatchObject({ changed: 1, added: 2, removed: 0, identical: false, unit: 'words' });
		expect(describeText(result)).toBe('1 change, 2 words added');
		const removed = compareText('one two three four', 'one four');
		expect(removed).toMatchObject({ changed: 0, added: 0, removed: 2 });
		expect(describeText(removed)).toBe('2 words removed');
		expect(removed.parts.filter((p) => p.type === 'remove').map((p) => p.value.trim())).toEqual([
			'two three',
		]);
	});

	it('treats whitespace-only differences as the same text', () => {
		const result = compareText('Hello world\nagain', 'Hello  world again');
		expect(result.identical).toBe(true);
		expect(describeText(result)).toBe('Same text');
	});

	it('compares real PDFs end to end', async () => {
		const a = await texts(await textPdf([LOREM[0]!, `${LOREM[1]!}\nSecond line stays`, LOREM[2]!]));
		const b = await texts(
			await textPdf([
				LOREM[0]!,
				'An inserted page with new words',
				`${LOREM[1]!.replace('grew', 'fell')}\nSecond line stays`,
			]),
		);
		expect(a[1]).toBe(`${LOREM[1]}\nSecond line stays`);
		const pairs = pairPages(a, b, 'content');
		expect(pairs).toEqual([{ a: 0, b: 0 }, { b: 1 }, { a: 1, b: 2 }, { a: 2 }]);
		const results: PairResult[] = pairs.map((pair) => ({
			pair,
			text: pair.a !== undefined && pair.b !== undefined ? compareText(a[pair.a]!, b[pair.b]!) : undefined,
		}));
		expect(results.map((r) => r.text && describeText(r.text))).toEqual([
			'Same text',
			undefined,
			'1 change',
			undefined,
		]);
		expect(results.map(isChanged)).toEqual([false, true, true, true]);
		expect(describeComparison(results)).toBe('3 pages differ: 1 changed, 1 added, 1 removed.');
		expect(results.map((r) => pairLabel(r.pair))).toEqual([
			'Page 1',
			'Page 2 (added)',
			'Page 2 → 3',
			'Page 3 (removed)',
		]);
	});
});

describe('pixel differences', () => {
	it('classifies differing pixels and pads the smaller page with white', () => {
		const a = bitmap(10, 10);
		const b = bitmap(12, 10);
		a.set(2, 2, [0, 0, 0]); // only in the original
		b.set(7, 7, [0, 0, 0]); // only in the changed page
		a.set(5, 5, [0, 0, 0]);
		b.set(5, 5, [200, 0, 0]); // ink in both, different colour
		a.set(1, 8, [30, 30, 30]);
		b.set(1, 8, [50, 50, 50]); // within the threshold: same
		b.set(11, 0, [0, 0, 255]); // in the area only the changed page has
		const diff = pixelDiff(a, b, 40, 4);
		expect([diff.width, diff.height, diff.count]).toEqual([12, 10, 4]);
		const at = (x: number, y: number) => diff.mask[y * 12 + x];
		expect([at(2, 2), at(7, 7), at(5, 5), at(1, 8), at(11, 0)]).toEqual([1, 2, 3, 0, 2]);
		expect(diff.ratio).toBeCloseTo(4 / 120);
	});

	it('treats transparent pixels as paper', () => {
		const a = bitmap(4, 4);
		const b = bitmap(4, 4, 0);
		expect(pixelDiff(a, b).count).toBe(0);
	});

	it('joins nearby differences into boxes', () => {
		const width = 40;
		const height = 30;
		const mask = new Uint8Array(width * height);
		const mark = (x: number, y: number) => (mask[y * width + x] = 1);
		// A word: pixels in neighbouring cells.
		mark(1, 1);
		mark(5, 2);
		mark(9, 5);
		// Far away.
		mark(35, 25);
		expect(diffBoxes(mask, width, height, 4)).toEqual([
			{ x: 0, y: 0, width: 12, height: 8 },
			{ x: 32, y: 24, width: 4, height: 4 },
		]);
		expect(diffBoxes(new Uint8Array(16), 4, 4)).toEqual([]);
	});

	it('draws an overlay with tinted differences on a faded page', () => {
		const a = bitmap(3, 1);
		const b = bitmap(3, 1);
		a.set(0, 0, [0, 0, 0]);
		b.set(1, 0, [0, 0, 0]);
		a.set(2, 0, [0, 0, 0]);
		b.set(2, 0, [0, 0, 0]);
		const diff = pixelDiff(a, b);
		const out = overlay(a, b, diff, 0.5);
		expect([...out.subarray(0, 4)]).toEqual([...TINTS.removed, 255]);
		expect([...out.subarray(4, 8)]).toEqual([...TINTS.added, 255]);
		// Unchanged ink, faded halfway to white.
		expect([...out.subarray(8, 12)]).toEqual([128, 128, 128, 255]);
	});
});

describe('summary', () => {
	it('describes the comparison', () => {
		expect(describeComparison([{ pair: { a: 0, b: 0 }, visual: 0 }])).toBe(
			'No differences: the PDFs look the same.',
		);
		expect(describeComparison([{ pair: { a: 0, b: 0 }, visual: 0.01 }])).toBe('1 page differs: 1 changed.');
		expect(describeComparison([{ pair: { a: 0, b: 0 } }], true)).toBe('No differences found so far.');
		expect(describeComparison([{ pair: { a: 0, b: 0 }, sizeChanged: true }], true)).toBe(
			'1 page differs so far: 1 changed.',
		);
	});
});
