import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, markdownToHtml } from './logic';

describe('html-markdown', () => {
	it('converts HTML to Markdown', () => {
		const md = htmlToMarkdown(
			'<h1>Title</h1><p>Some <strong>bold</strong> and <em>italic</em> with a <a href="https://x.test">link</a>.</p><ul><li>One</li><li>Two</li></ul><pre><code class="language-js">let a = 1;</code></pre><script>alert(1)</script>',
		);
		expect(md).toBe(
			'# Title\n\nSome **bold** and _italic_ with a [link](https://x.test).\n\n-   One\n-   Two\n\n```js\nlet a = 1;\n```',
		);
	});
	it('keeps tables and strikethrough (GFM)', () => {
		const md = htmlToMarkdown(
			'<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table><p><del>old</del></p>',
		);
		expect(md).toContain('| A | B |');
		expect(md).toContain('| 1 | 2 |');
		expect(md).toContain('~old~');
	});
	it('honours options', () => {
		expect(
			htmlToMarkdown('<h2>Hi</h2>', {
				headingStyle: 'setext',
				bulletListMarker: '*',
				codeBlockStyle: 'fenced',
				linkStyle: 'inlined',
			}),
		).toBe('Hi\n--');
	});
	it('converts Markdown to HTML', () => {
		expect(markdownToHtml('# Hi\n\n- a\n- b')).toBe('<h1>Hi</h1>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
		expect(markdownToHtml('')).toBe('');
	});
});
