import { describe, expect, it } from 'vitest';
import { buildRegex, findMatches, replaceMatches, toSegments } from './logic';

describe('regex', () => {
	it('finds all matches with the g flag and only the first without it', () => {
		const all = findMatches('\\d+', 'g', 'a1 b22 c333');
		expect(all.matches.map((m) => [m.index, m.end, m.value])).toEqual([
			[1, 2, '1'],
			[4, 6, '22'],
			[8, 11, '333'],
		]);
		expect(all.truncated).toBe(false);
		expect(findMatches('\\d+', '', 'a1 b22').matches).toHaveLength(1);
		expect(findMatches('x', 'g', 'abc').matches).toEqual([]);
	});

	it('reports numbered and named capture groups', () => {
		const [match] = findMatches('(?<year>\\d{4})-(\\d{2})(-\\d{2})?', 'g', 'on 2024-05').matches;
		expect(match?.groups).toEqual(['2024', '05', undefined]);
		expect(match?.named).toEqual({ year: '2024' });
	});

	it('terminates on zero-length matches, including astral characters', () => {
		expect(findMatches('', 'g', 'abc').matches).toEqual([]);
		expect(findMatches('x*', 'g', 'abc').matches.map((m) => m.index)).toEqual([0, 1, 2, 3]);
		expect(findMatches('(?:)', 'gu', '👋a').matches.map((m) => m.index)).toEqual([0, 2, 3]);
		expect(findMatches('^', 'gm', 'a\nb').matches.map((m) => m.index)).toEqual([0, 2]);
		expect(findMatches('a|', 'gy', 'aab').matches.map((m) => m.value)).toEqual(['a', 'a', '', '']);
		expect(findMatches('a', 'y', 'aab').matches).toHaveLength(1);
	});

	it('caps the number of matches', () => {
		const result = findMatches('a', 'g', 'a'.repeat(1500));
		expect(result.matches).toHaveLength(1000);
		expect(result.truncated).toBe(true);
		expect(findMatches('a', 'g', 'a'.repeat(1000)).truncated).toBe(false);
	});

	it('explains invalid patterns and flags', () => {
		expect(() => buildRegex('(', 'g')).toThrow(/^Invalid pattern: /);
		expect(() => buildRegex('(', 'g')).not.toThrow(/Invalid regular expression/);
		expect(() => buildRegex('a', 'gx')).toThrow(/Unknown flag "x"/);
		expect(() => buildRegex('a', 'gg')).toThrow(/more than once/);
		expect(() => findMatches('[', 'g', 'abc')).toThrow(/Invalid pattern/);
	});

	it('splits text into highlight segments', () => {
		const text = 'foo bar';
		const { matches } = findMatches('o*', 'g', text);
		expect(toSegments(text, matches)).toEqual([
			{ text: 'f', match: null },
			{ text: 'oo', match: 1 },
			{ text: ' bar', match: null },
		]);
		expect(toSegments(text, [])).toEqual([{ text, match: null }]);
		expect(toSegments('', [])).toEqual([]);
	});

	it('replaces with group references', () => {
		expect(replaceMatches('(\\w+)@(?<host>\\w+)', 'g', 'a@b c@d', '$<host>:$1')).toBe('b:a d:c');
		expect(replaceMatches('a', '', 'aaa', 'b')).toBe('baa');
		expect(replaceMatches('', 'g', 'abc', '-')).toBe('abc');
	});
});
