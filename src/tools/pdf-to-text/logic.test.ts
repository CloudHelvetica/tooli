import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { rawTextPages } from '~/lib/testing/pdfjs';
import {
	describeText,
	joinPages,
	pageLines,
	pageText,
	paragraphs,
	toRuns,
	unwrap,
	type Line,
	type TextRun,
} from './logic';

const run = (str: string, x: number, y: number, eol = false, size = 10): TextRun => ({
	str,
	x,
	y,
	width: str.length * size * 0.5,
	size,
	eol,
});

describe('pageLines', () => {
	it('starts a new line at an end-of-line mark or when the baseline moves', () => {
		const lines = pageLines([
			run('Hello', 10, 100),
			run(' ', 35, 100),
			run('world', 40, 100, true),
			run('Next', 10, 112),
			run('line', 10, 124),
		]);
		expect(lines.map((l) => l.text)).toEqual(['Hello world', 'Next', 'line']);
		expect(lines.map((l) => l.y)).toEqual([100, 112, 124]);
	});

	it('adds a space between runs with a gap, but not inside a word', () => {
		const lines = pageLines([run('Kern', 10, 50), run('ing', 30, 50), run('works', 60, 50)]);
		expect(lines[0]!.text).toBe('Kerning works');
	});

	it('keeps superscripts on their line and drops empty runs', () => {
		const lines = pageLines([run('E = mc', 10, 50), run('2', 40, 47, false, 6), run('', 0, 0, true)]);
		expect(lines.map((l) => l.text)).toEqual(['E = mc2']);
	});
});

describe('paragraphs', () => {
	const line = (text: string, y: number, size = 10): Line => ({ text, y, size });

	it('breaks at wide gaps, jumps up the page and size changes', () => {
		const paras = paragraphs([
			line('Title', 40, 18),
			line('First line', 70),
			line('second line', 82),
			line('New paragraph', 106),
			line('last', 118),
			line('Next column', 70),
		]);
		expect(paras.map((p) => p.map((l) => l.text))).toEqual([
			['Title'],
			['First line', 'second line'],
			['New paragraph', 'last'],
			['Next column'],
		]);
	});

	it('treats evenly double-spaced text as one paragraph', () => {
		const paras = paragraphs([line('a', 0), line('b', 24), line('c', 48), line('d', 72)]);
		expect(paras).toHaveLength(1);
	});
});

describe('unwrap', () => {
	it('joins lines and rejoins hyphenated words', () => {
		expect(unwrap(['The quick brown', 'fox jumps'])).toBe('The quick brown fox jumps');
		expect(unwrap(['an exam-', 'ple of this'])).toBe('an example of this');
		expect(unwrap(['well-', 'Known'])).toBe('well- Known');
		expect(unwrap(['hy­', 'phen'])).toBe('hyphen');
	});
});

describe('joining pages', () => {
	it('separates pages as asked', () => {
		expect(joinPages(['One', 'Two'], [1, 2], 'blank')).toBe('One\n\nTwo');
		expect(joinPages(['One', '', 'Three'], [1, 2, 3], 'none')).toBe('One\nThree');
		expect(joinPages(['One', 'Two'], [2, 5], 'marker')).toBe(
			'--- Page 2 ---\n\nOne\n\n--- Page 5 ---\n\nTwo',
		);
		expect(joinPages(['One', 'Two'], [1, 2], 'formfeed')).toBe('One\n\fTwo');
	});

	it('counts words and characters', () => {
		expect(describeText("It's 3.5 well-known words")).toBe('4 words · 25 characters');
		expect(describeText('')).toBe('0 words · 0 characters');
	});
});

describe('with pdf.js', () => {
	it('reads lines and paragraphs from a real PDF', async () => {
		const doc = await PDFDocument.create();
		const font = await doc.embedFont(StandardFonts.Helvetica);
		const page = doc.addPage([400, 400]);
		const lines: [string, number][] = [
			['A Heading', 30],
			['The first paragraph runs over an exam-', 12],
			['ple line break.', 12],
			['A second paragraph.', 12],
		];
		let y = 360;
		for (const [i, [text, size]] of lines.entries()) {
			page.drawText(text, { x: 40, y, font, size });
			y -= i === 0 || i === 2 ? 40 : 15;
		}
		doc.addPage([400, 400]).drawText('Page two', { x: 40, y: 300, font, size: 12 });
		const pages = await rawTextPages(await doc.save());
		const texts = pages.map((p) => pageText(toRuns(p.items, p.toView), 'paragraphs'));
		expect(texts).toEqual([
			'A Heading\n\nThe first paragraph runs over an example line break.\n\nA second paragraph.',
			'Page two',
		]);
		const kept = pageText(toRuns(pages[0]!.items, pages[0]!.toView), 'lines');
		expect(kept).toBe(
			'A Heading\n\nThe first paragraph runs over an exam-\nple line break.\n\nA second paragraph.',
		);
	});
});
