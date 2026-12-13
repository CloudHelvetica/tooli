import { describe, expect, it } from 'vitest';
import { renderMarkdown, SAMPLE } from './logic';

describe('markdown', () => {
	it('renders headings, emphasis and links', () => {
		expect(renderMarkdown('# Title')).toBe('<h1>Title</h1>\n');
		expect(renderMarkdown('**bold** and *em*')).toBe('<p><strong>bold</strong> and <em>em</em></p>\n');
		expect(renderMarkdown('[a](https://example.com)')).toContain('<a href="https://example.com">a</a>');
	});

	it('renders GFM tables, strikethrough and task lists', () => {
		const table = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |');
		expect(table).toContain('<table>');
		expect(table).toContain('<th>a</th>');
		expect(table).toContain('<td>2</td>');
		expect(renderMarkdown('~~gone~~')).toContain('<del>gone</del>');
		expect(renderMarkdown('- [x] done')).toMatch(/<input[^>]*checked/);
	});

	it('escapes code and keeps the language class', () => {
		const html = renderMarkdown('```html\n<b>&</b>\n```');
		expect(html).toContain('<pre><code class="language-html">');
		expect(html).toContain('&lt;b&gt;&amp;&lt;/b&gt;');
		expect(renderMarkdown('`<i>`')).toContain('<code>&lt;i&gt;</code>');
	});

	it('returns an empty string for empty input', () => {
		expect(renderMarkdown('')).toBe('');
	});

	it('does not sanitise — raw HTML passes through for DOMPurify to handle', () => {
		expect(renderMarkdown('<script>alert(1)</script>')).toContain('<script>');
	});

	it('renders the sample document', () => {
		const html = renderMarkdown(SAMPLE);
		for (const tag of ['<h1>', '<h2>', '<ul>', '<ol>', '<pre>', '<table>', '<blockquote>', '<hr>']) {
			expect(html).toContain(tag);
		}
	});
});
