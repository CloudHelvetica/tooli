import { describe, expect, it } from 'vitest';
import { processLines, shuffleLines, splitLines } from './logic';

describe('lines', () => {
	it('splits LF and CRLF and ignores one trailing newline', () => {
		expect(splitLines('')).toEqual([]);
		expect(splitLines('a\r\nb\n')).toEqual(['a', 'b']);
		expect(splitLines('a\n\n')).toEqual(['a', '']);
	});

	it('passes text through untouched with no options', () => {
		expect(processLines(' b \n\na')).toEqual({ output: ' b \n\na', before: 3, after: 3 });
		expect(processLines('')).toEqual({ output: '', before: 0, after: 0 });
	});

	it('trims and removes empty lines', () => {
		const result = processLines('  a  \n   \n\tb\n', { trim: true, removeEmpty: true });
		expect(result).toEqual({ output: 'a\nb', before: 3, after: 2 });
		// Whitespace-only lines count as empty even without trim.
		expect(processLines('a\n  \nb', { removeEmpty: true }).output).toBe('a\nb');
	});

	it('removes duplicates, keeping the first occurrence', () => {
		expect(processLines('b\na\nb\nB', { dedupe: true }).output).toBe('b\na\nB');
		expect(processLines('b\na\nb\nB', { dedupe: true, ignoreCase: true }).output).toBe('b\na');
	});

	it('sorts alphabetically, naturally and by length', () => {
		const text = 'item10\nitem2\nitem1';
		expect(processLines(text, { sort: 'az' }).output).toBe('item1\nitem10\nitem2');
		expect(processLines(text, { sort: 'za' }).output).toBe('item2\nitem10\nitem1');
		expect(processLines(text, { sort: 'natural' }).output).toBe('item1\nitem2\nitem10');
		expect(processLines('ccc\na\nbb\nd', { sort: 'length' }).output).toBe('a\nd\nbb\nccc');
		expect(processLines('10\n9\n100', { sort: 'natural', reverse: true }).output).toBe('100\n10\n9');
	});

	it('adds prefix, suffix and line numbers last', () => {
		const result = processLines('b\na', { sort: 'az', prefix: '"', suffix: '",', numbers: true });
		expect(result.output).toBe('1. "a",\n2. "b",');
	});

	it('shuffles deterministically with a supplied random source', () => {
		expect(shuffleLines('a\nb\nc', () => 0)).toBe('b\nc\na');
		const shuffled = shuffleLines('a\nb\nc\nd\ne');
		expect(shuffled.split('\n').sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
		expect(shuffleLines('')).toBe('');
	});
});
