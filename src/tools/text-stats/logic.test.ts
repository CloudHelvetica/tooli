import { describe, expect, it } from 'vitest';
import { formatDuration, textStats, topWords } from './logic';

describe('text-stats', () => {
	it('returns zeros for empty text', () => {
		expect(textStats('')).toEqual({
			characters: 0,
			charactersNoSpaces: 0,
			words: 0,
			sentences: 0,
			paragraphs: 0,
			lines: 0,
			bytes: 0,
			readingSeconds: 0,
		});
	});

	it('counts a simple text', () => {
		const stats = textStats('Hello world. How are you?\n\nSecond paragraph here!');
		expect(stats.words).toBe(8);
		expect(stats.sentences).toBe(3);
		expect(stats.paragraphs).toBe(2);
		expect(stats.lines).toBe(3);
		expect(stats.characters).toBe(49);
		expect(stats.charactersNoSpaces).toBe(41);
	});

	it('counts emoji as one character but several bytes', () => {
		const stats = textStats('👨‍👩‍👧 é');
		expect(stats.characters).toBe(3);
		expect(stats.charactersNoSpaces).toBe(2);
		expect(stats.bytes).toBe(21);
	});

	it('handles contractions, whitespace-only text and CRLF', () => {
		expect(textStats("don't stop").words).toBe(2);
		expect(textStats('  \n \n').words).toBe(0);
		expect(textStats('  \n \n').paragraphs).toBe(0);
		expect(textStats('a\r\nb').lines).toBe(2);
	});

	it('estimates reading time at 200 words per minute', () => {
		expect(textStats('word '.repeat(300)).readingSeconds).toBe(90);
		expect(formatDuration(0)).toBe('0 s');
		expect(formatDuration(90)).toBe('1 min 30 s');
		expect(formatDuration(120)).toBe('2 min');
	});

	it('finds the most frequent words case-insensitively', () => {
		expect(topWords('The cat and the dog and THE bird', 2)).toEqual([
			{ word: 'the', count: 3 },
			{ word: 'and', count: 2 },
		]);
		expect(topWords('')).toEqual([]);
	});
});
