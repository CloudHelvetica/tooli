import { describe, expect, it } from 'vitest';
import { computeDiff, toLines } from './logic';

describe('text-diff', () => {
	it('diffs by line', () => {
		const result = computeDiff('a\nb\nc', 'a\nx\nc\nd');
		expect(toLines(result.parts)).toEqual([
			{ type: 'same', value: 'a' },
			{ type: 'remove', value: 'b' },
			{ type: 'add', value: 'x' },
			{ type: 'same', value: 'c' },
			{ type: 'add', value: 'd' },
		]);
		expect(result).toMatchObject({ added: 2, removed: 1, identical: false });
	});

	it('ignores a missing final newline and CRLF line endings in line mode', () => {
		expect(computeDiff('a\r\nb', 'a\nb\n')).toMatchObject({ added: 0, removed: 0, identical: true });
		expect(toLines(computeDiff('a\nb', 'a\nb\nc').parts)).toEqual([
			{ type: 'same', value: 'a' },
			{ type: 'same', value: 'b' },
			{ type: 'add', value: 'c' },
		]);
	});

	it('diffs by word', () => {
		const result = computeDiff('the quick brown fox', 'the slow brown fox jumps', 'words');
		expect(result.parts.filter((p) => p.type !== 'same')).toEqual([
			{ type: 'remove', value: 'quick' },
			{ type: 'add', value: 'slow' },
			{ type: 'add', value: 'jumps' },
		]);
		expect(result).toMatchObject({ added: 2, removed: 1 });
	});

	it('diffs by character without splitting emoji', () => {
		const result = computeDiff('a👋c', 'a🎉cd', 'chars');
		expect(result.parts).toEqual([
			{ type: 'same', value: 'a' },
			{ type: 'remove', value: '👋' },
			{ type: 'add', value: '🎉' },
			{ type: 'same', value: 'c' },
			{ type: 'add', value: 'd' },
		]);
		expect(result).toMatchObject({ added: 2, removed: 1 });
	});

	it('handles empty and identical inputs', () => {
		expect(computeDiff('', '')).toEqual({ parts: [], added: 0, removed: 0, identical: true });
		expect(computeDiff('same', 'same', 'chars').identical).toBe(true);
		expect(computeDiff('', 'new\nlines')).toMatchObject({ added: 2, removed: 0 });
	});

	it('keeps blank lines when exploding parts', () => {
		expect(toLines([{ type: 'add', value: 'a\n\nb\n' }]).map((l) => l.value)).toEqual(['a', '', 'b']);
	});

	it('rejects unknown modes', () => {
		expect(() => computeDiff('a', 'b', 'sentences' as never)).toThrow(/Unknown diff mode/);
	});
});
