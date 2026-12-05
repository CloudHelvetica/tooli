import { describe, expect, it } from 'vitest';
import { escapeHtml, unescapeHtml } from './logic';

describe('html-entities', () => {
	it('escapes the five special characters', () => {
		expect(escapeHtml(`<a href="x?a=1&b=2">it's</a>`)).toBe(
			'&lt;a href=&quot;x?a=1&amp;b=2&quot;&gt;it&#39;s&lt;/a&gt;',
		);
		expect(escapeHtml('')).toBe('');
	});

	it('leaves non-ASCII alone unless asked', () => {
		expect(escapeHtml('café €5 👋')).toBe('café €5 👋');
		expect(escapeHtml('café €5 👋', true)).toBe('caf&#233; &#8364;5 &#128075;');
		expect(escapeHtml('a b\n', true)).toBe('a&#160;b\n');
	});

	it('unescapes named entities', () => {
		expect(unescapeHtml('&lt;p&gt; &copy; 2024 &mdash; Tom &amp; Jerry&hellip; &euro;5 &ldquo;hi&rdquo;')).toBe(
			'<p> © 2024 — Tom & Jerry… €5 “hi”',
		);
		expect(unescapeHtml('a&nbsp;b')).toBe('a b');
	});

	it('unescapes decimal and hex numeric entities', () => {
		expect(unescapeHtml('&#39;&#x27;&#X3C;&#128075;&#x1F44B;')).toBe(`''<👋👋`);
	});

	it('round-trips with the non-ASCII option', () => {
		const text = `<b>"héllo" & 'wörld'</b> 日本語 👋`;
		expect(unescapeHtml(escapeHtml(text, true))).toBe(text);
		expect(unescapeHtml(escapeHtml(text))).toBe(text);
	});

	it('decodes one level only and leaves unknown or malformed entities alone', () => {
		expect(unescapeHtml('&amp;lt;')).toBe('&lt;');
		expect(unescapeHtml('&bogus; &amp &; &#; &#xZZ; &AMP; &constructor;')).toBe(
			'&bogus; &amp &; &#; &#xZZ; &AMP; &constructor;',
		);
	});

	it('maps invalid code points to U+FFFD', () => {
		expect(unescapeHtml('&#0;&#xD800;&#x110000;&#99999999999999999999;')).toBe('����');
	});
});
