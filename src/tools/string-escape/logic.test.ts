import { describe, expect, it } from 'vitest';
import { convert, MODES, type Mode } from './logic';

const SAMPLE = 'He said "Hello, world!"\nPath: C:\\temp\\new <b>bold</b> & \'quotes\' ${x} - 😀\t\u2028';

describe('string-escape', () => {
	it('round-trips every format', () => {
		for (const { value } of MODES)
			expect(convert(convert(SAMPLE, value, 'escape'), value, 'unescape'), value).toBe(SAMPLE);
	});

	it('escapes JSON and accepts input with or without quotes', () => {
		expect(convert('a"b\\c\n', 'json', 'escape')).toBe('a\\"b\\\\c\\n');
		expect(convert('a\\"b\\n', 'json', 'unescape')).toBe('a"b\n');
		expect(convert('"a\\u00e9"', 'json', 'unescape')).toBe('aé');
		expect(() => convert('bad \\q', 'json', 'unescape')).toThrow(/Not a valid JSON string/);
	});

	it('escapes and unescapes JavaScript', () => {
		expect(convert("it's `${x}`\0\x01", 'js', 'escape')).toBe("it\\'s \\`\\${x}\\`\\x00\\x01");
		expect(convert('\\x41\\u0042\\u{1F600}\\0\\q', 'js', 'unescape')).toBe('AB😀\0q');
		expect(convert('a\\\nb', 'js', 'unescape')).toBe('ab');
		expect(() => convert('abc\\', 'js', 'unescape')).toThrow(/lone backslash/);
		expect(() => convert('\\12', 'js', 'unescape')).toThrow(/Legacy octal escape "\\1" at position 0/);
		expect(() => convert('\\xZZ', 'js', 'unescape')).toThrow(/Invalid \\x escape/);
		expect(() => convert('\\u{110000}', 'js', 'unescape')).toThrow(/Invalid \\u\{…\} escape/);
	});

	it('handles HTML and XML entities', () => {
		expect(convert('<a href="x">&\'</a>', 'html', 'escape')).toBe(
			'&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;',
		);
		expect(convert('&copy; &#169; &#xA9; &bogus;', 'html', 'unescape')).toBe('© © © &bogus;');
		expect(convert('\'"', 'xml', 'escape')).toBe('&apos;&quot;');
		expect(convert('&lt;&#x41;&apos;', 'xml', 'unescape')).toBe("<A'");
		expect(() => convert('&copy;', 'xml', 'unescape')).toThrow(/Unknown XML entity "&copy;"/);
	});

	it('quotes CSV fields only when needed', () => {
		expect(convert('plain', 'csv', 'escape')).toBe('plain');
		expect(convert('a,"b"', 'csv', 'escape')).toBe('"a,""b"""');
		expect(convert(' padded', 'csv', 'escape')).toBe('" padded"');
		expect(convert('"a,""b"""', 'csv', 'unescape')).toBe('a,"b"');
		expect(() => convert('"open', 'csv', 'unescape')).toThrow(/closing double quote/);
		expect(() => convert('"a"b"', 'csv', 'unescape')).toThrow(/must be doubled/);
	});

	it('doubles SQL quotes', () => {
		expect(convert("O'Brien", 'sql', 'escape')).toBe("O''Brien");
		expect(convert("'O''Brien'", 'sql', 'unescape')).toBe("O'Brien");
		expect(() => convert("O'Brien", 'sql', 'unescape')).toThrow(/must be doubled/);
	});

	it('escapes regex metacharacters so they match literally, even with the v flag', () => {
		const text = 'a.b*c+(d)[e]{f}|g^h$i\\j/k-l?';
		const escaped = convert(text, 'regex', 'escape');
		expect(new RegExp(`^${escaped}$`, 'v').test(text)).toBe(true);
		expect(convert('\\\\x2d', 'regex', 'unescape')).toBe('\\x2d');
	});

	it('rejects an unknown format', () => {
		expect(() => convert('x', 'yaml' as Mode, 'escape')).toThrow(/Unknown format/);
	});
});
