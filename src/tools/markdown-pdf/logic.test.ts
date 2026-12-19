import { describe, expect, it } from 'vitest';
import {
	buildDocument,
	documentCss,
	pdfFileName,
	titleFromMarkdown,
	withPageBreaks,
	type DocumentOptions,
} from './logic';

const options: DocumentOptions = {
	theme: 'clean',
	pageSize: 'A4',
	fontSize: 11,
	margin: 18,
	pageNumbers: true,
	title: 'Q4 <Report>',
};

describe('titleFromMarkdown', () => {
	it('reads the first heading without formatting', () => {
		expect(titleFromMarkdown('Intro\n\n# The **Big** [Plan](x.md) #\n\n# Second')).toBe('The Big Plan');
		expect(titleFromMarkdown('My Title\n========\n\ntext')).toBe('My Title');
		expect(titleFromMarkdown('no headings')).toBe('');
	});
});

describe('pdfFileName', () => {
	it('makes a safe file name', () => {
		expect(pdfFileName('Report: Q4/2026')).toBe('Report - Q4 - 2026.pdf');
		expect(pdfFileName('  ')).toBe('document.pdf');
	});
});

describe('documentCss', () => {
	it('sets the page size, margin and page numbers', () => {
		const css = documentCss(options);
		expect(css).toContain('size: A4;');
		expect(css).toContain('margin: 18mm;');
		expect(css).toContain('counter(page)');
		expect(css).toContain('font-size: 11pt;');
		expect(documentCss({ ...options, pageNumbers: false })).not.toContain('counter(page)');
		expect(documentCss({ ...options, theme: 'serif' })).toContain('Charter');
	});
});

describe('buildDocument', () => {
	it('wraps the body and escapes the title', () => {
		const html = buildDocument('<p>Hi</p>', options);
		expect(html).toMatch(/^<!DOCTYPE html>/);
		expect(html).toContain('<title>Q4 &lt;Report&gt;</title>');
		expect(html).toContain('<body>\n<p>Hi</p>\n</body>');
	});
});

describe('withPageBreaks', () => {
	it('turns page-break markers into breaks', () => {
		expect(withPageBreaks('a\n<!-- pagebreak -->\nb\n\\newpage\nc')).toBe(
			'a\n<div class="page-break"></div>\nb\n<div class="page-break"></div>\nc',
		);
		expect(withPageBreaks('text <!-- pagebreak --> inline')).toBe('text <!-- pagebreak --> inline');
	});
});
