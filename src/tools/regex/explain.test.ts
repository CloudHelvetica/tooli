import { describe, expect, it } from 'vitest';
import { explainRegex, type Part } from './explain';

const texts = (pattern: string, flags = '') => explainRegex(pattern, flags).parts.map((p) => p.text);

/** Every part's source must be exactly what stands at its position. */
function checkPositions(pattern: string, parts: Part[]): void {
	for (const part of parts) {
		expect(pattern.slice(part.start, part.end)).toBe(part.source);
		checkPositions(pattern, part.children);
	}
}

describe('explainRegex', () => {
	it('explains a date pattern', () => {
		expect(texts('^\\d{4}-\\d{2}$')).toEqual([
			'the start of the text',
			'exactly four digits (0–9)',
			'“-”',
			'exactly two digits (0–9)',
			'the end of the text',
		]);
		expect(explainRegex('\\d+ cats').summary).toBe(
			'Matches one or more digits (0–9), then the text “ cats”.',
		);
	});

	it('joins plain text, and splits off the character a quantifier applies to', () => {
		expect(texts('colou?r')).toEqual(['the text “colo”', 'optionally “u”', '“r”']);
		expect(texts('a\\.b\\/c')).toEqual(['the text “a.b/c”']);
		expect(texts('ab{2,3}')).toEqual(['“a”', '“b”, repeated two to three times']);
		expect(texts('a{,3}')).toEqual(['the text “a{,3}”']);
	});

	it('explains quantifiers, lazy ones included', () => {
		expect(texts('\\s*')).toEqual(['zero or more whitespace characters (space, tab, line break)']);
		expect(texts('.+?')).toEqual(['one or more of any character except a line break (as few as possible)']);
		expect(texts('.*', 's')).toEqual(['zero or more of any character']);
		expect(texts('\\w{12,}')).toEqual(['12 or more letters, digits or underscores']);
		expect(texts('\\d{0,3}')).toEqual(['up to three digits (0–9)']);
	});

	it('explains character classes', () => {
		expect(texts('[a-z]')).toEqual(['a small letter (a–z)']);
		expect(texts('[A-F0-9_-]+')).toEqual([
			'one or more of: a character from “A” to “F”, a digit (0–9), “_” or “-”',
		]);
		expect(texts('[^"\\s]')).toEqual(['any character except whitespace or “"”']);
		expect(texts('[\\w.]')).toEqual(['a letter, digit or underscore or “.”']);
		expect(texts('[]')).toEqual(['nothing (an empty set never matches)']);
		expect(texts('[)(|]x')).toEqual(['“)”, “(” or “|”', '“x”']);
	});

	it('numbers and names groups, and refers back to them', () => {
		const { parts } = explainRegex('(?<q>["\'])(.*?)\\k<q>(?:x|yz)\\2');
		expect(parts.map((p) => p.text)).toEqual([
			'group 1, named “q” (“"” or “\'”)',
			'group 2 (zero or more of any character except a line break (as few as possible))',
			'the same text that group “q” matched',
			'a group that is not captured (one of two options)',
			'the same text that group 2 matched',
		]);
		expect(parts[3]!.children[0]!.children.map((c) => [c.source, c.text])).toEqual([
			['x', 'Option 1: “x”'],
			['yz', 'Option 2: the text “yz”'],
		]);
	});

	it('explains lookarounds, boundaries and alternatives', () => {
		expect(texts('\\bfoo(?!bar)')).toEqual([
			'a word boundary',
			'the text “foo”',
			'a position not followed by the text “bar”',
		]);
		expect(texts('(?<=\\$)\\d')).toEqual(['a position preceded by “$”', 'a digit (0–9)']);
		expect(texts('a|b|')[0]).toBe('one of three options');
		expect(explainRegex('a|').parts[0]!.children[1]!.text).toBe('Option 2: nothing');
	});

	it('reads escapes and Unicode', () => {
		expect(texts('\\x41\\u0042\\u{43}', 'u')).toEqual(['the text “ABC”']);
		expect(texts('\\p{Lu}\\P{L}+', 'u')).toEqual([
			'a capital letter',
			'one or more of anything but a letter',
		]);
		expect(texts('\\p{Script=Greek}', 'u')).toEqual(['a Greek character']);
		expect(texts('👋+', 'u')).toEqual(['“👋”, repeated one or more times']);
		expect(texts('[\\p{L}--[a-z]]', 'v')).toEqual(['a letter, except a small letter (a–z)']);
	});

	it('explains flags', () => {
		expect(texts('^a$', 'm')).toEqual(['the start of a line', '“a”', 'the end of a line']);
		expect(explainRegex('a', 'gi').flags.map((f) => f.flag)).toEqual(['g', 'i']);
		expect(explainRegex('', 'g')).toMatchObject({ summary: '', parts: [] });
	});

	it('terminates and keeps positions right on awkward patterns', () => {
		const patterns = [
			'(?<user>[\\w.]+)@(?<domain>[\\w.]+\\.\\w+)',
			'^(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)(?:\\.(?!$)|$)){4}$',
			'(a(b(c)?)*)+|[^\\]\\\\]{2,}?',
			'(?i:abc)(?-i:d)',
			'\\1(a)[\\b]\\0',
			'[a-\\d]',
			'{}]',
			'()',
			'\\cA\\-',
		];
		for (const pattern of patterns) {
			// Older engines don't know (?i:…) yet.
			if (!pattern.includes('(?i')) expect(() => new RegExp(pattern)).not.toThrow();
			checkPositions(pattern, explainRegex(pattern).parts);
		}
	});
});
