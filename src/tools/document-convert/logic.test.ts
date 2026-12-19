import { describe, expect, it } from 'vitest';
import {
	ACCEPT,
	detectInput,
	explainPandocError,
	inputById,
	outputById,
	pandocOptions,
	replaceMissingImages,
} from './logic';

const opts = { toc: false, numberSections: false, paper: 'a4' as const, fontSize: '11pt' as const };

describe('detectInput', () => {
	it('goes by extension', () => {
		expect(detectInput('Report.DOCX')?.id).toBe('docx');
		expect(detectInput('notes.md')?.id).toBe('markdown');
		expect(detectInput('page.htm')?.id).toBe('html');
		expect(detectInput('paper.tex')?.id).toBe('latex');
		expect(detectInput('image.png')).toBeUndefined();
		expect(ACCEPT).toContain('.docx');
	});
});

describe('pandocOptions', () => {
	it('reads a binary input from a file and writes a binary output to one', () => {
		expect(pandocOptions(inputById('docx')!, outputById('odt')!, opts, 'in.docx', 'out.odt')).toEqual({
			from: 'docx',
			to: 'odt',
			'input-files': ['in.docx'],
			standalone: true,
			'output-file': 'out.odt',
		});
	});

	it('embeds images in HTML and extracts them for text formats', () => {
		expect(pandocOptions(inputById('docx')!, outputById('html')!, opts, 'in.docx', 'x')).toMatchObject({
			to: 'html5',
			standalone: true,
			'embed-resources': true,
		});
		const md = pandocOptions(inputById('docx')!, outputById('gfm')!, { ...opts, toc: true }, 'in.docx', 'x');
		expect(md).toMatchObject({ to: 'gfm', 'extract-media': 'media', 'table-of-contents': true });
		expect(md.standalone).toBeUndefined();
	});

	it('goes through standalone Typst for PDF, with paper and font size', () => {
		const pdf = pandocOptions(
			inputById('markdown')!,
			outputById('pdf')!,
			{ ...opts, numberSections: true },
			undefined,
			'x',
		);
		expect(pdf).toEqual({
			from: 'markdown',
			to: 'typst',
			standalone: true,
			'number-sections': true,
			'extract-media': 'media',
			variables: { papersize: 'a4', fontsize: '11pt', 'section-numbering': '1.1' },
		});
		const plain = pandocOptions(inputById('markdown')!, outputById('pdf')!, opts, undefined, 'x');
		expect(plain.variables).toEqual({ papersize: 'a4', fontsize: '11pt' });
	});
});

describe('replaceMissingImages', () => {
	it('keeps images that are there and replaces the rest', () => {
		const source =
			'#box(image("media/a.png", width: 2in)) #image("https://x/y.png") #image("media/b.emf") #image("media/c.jpg")';
		const result = replaceMissingImages(source, new Set(['media/a.png', 'media/b.emf']), '/missing.svg');
		expect(result.source).toBe(
			'#box(image("media/a.png", width: 2in)) #image("/missing.svg") #image("/missing.svg") #image("/missing.svg")',
		);
		expect(result.missing).toEqual(['https://x/y.png', 'media/b.emf', 'media/c.jpg']);
	});

	it('handles escaped quotes', () => {
		expect(replaceMissingImages('image("a\\"b.png")', new Set(['a"b.png']), '/m.svg').missing).toEqual([]);
	});
});

describe('explainPandocError', () => {
	it('explains a broken container', () => {
		expect(
			explainPandocError("ERROR: couldn't unpack docx container: not enough bytes", inputById('docx')!),
		).toBe('This file isn’t a valid Word (.docx) document.');
	});

	it('passes on other errors', () => {
		expect(
			explainPandocError('[WASI stderr] Error at "source" (line 3): unexpected', inputById('latex')!),
		).toBe('Pandoc: Error at "source" (line 3): unexpected');
		expect(explainPandocError('', inputById('latex')!)).toBe('The document couldn’t be converted.');
		expect(
			explainPandocError(
				'ERROR: Error at "/stdin" (line 2, column 2):\nunexpected end of input\n\n ^',
				inputById('latex')!,
			),
		).toBe('Pandoc: Error at "/stdin" (line 2, column 2): unexpected end of input');
	});
});
