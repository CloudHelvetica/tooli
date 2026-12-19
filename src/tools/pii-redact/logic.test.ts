import { describe, expect, it } from 'vitest';
import {
	applyRedactions,
	chunkText,
	entitiesFrom,
	mergeEntities,
	patternEntities,
	spansFromPath,
	tokenByteLength,
	tokenOffsets,
	viterbi,
	type Entity,
} from './logic';

const LABELS = [
	'O',
	'B-private_person',
	'I-private_person',
	'E-private_person',
	'S-private_person',
	'S-private_email',
];

/** Logits that strongly prefer the given label at each token. */
function logitsFor(preferred: number[], strength = 5): number[] {
	return preferred.flatMap((p) => LABELS.map((_, j) => (j === p ? strength : 0)));
}

describe('viterbi', () => {
	it('follows the logits when they form valid spans', () => {
		const path = viterbi(logitsFor([0, 1, 3, 0, 5]), 5, LABELS);
		expect(path).toEqual([0, 1, 3, 0, 5]);
		expect(spansFromPath(path, LABELS)).toEqual([
			{ category: 'private_person', start: 1, end: 3 },
			{ category: 'private_email', start: 4, end: 5 },
		]);
	});

	it('never leaves a span open or starts one with I', () => {
		// Argmax would read O, I, I, O: not a valid span.
		const logits = logitsFor([0, 2, 2, 0], 2);
		const path = viterbi(logits, 4, LABELS);
		const tags = path.map((i) => LABELS[i]![0]);
		expect(tags[1]).not.toBe('I');
		expect(tags.at(-1) === 'B' || tags.at(-1) === 'I').toBe(false);
	});

	it('handles empty input', () => {
		expect(viterbi([], 0, LABELS)).toEqual([]);
	});
});

describe('token offsets', () => {
	it('decodes byte-level tokens', () => {
		expect(tokenByteLength('Ġhello')).toBe(6);
		expect(tokenByteLength('Ã©')).toBe(2);
		expect(tokenByteLength('<|endoftext|>')).toBe(13);
		expect(tokenByteLength('日本')).toBeUndefined();
	});

	it('maps tokens to UTF-16 offsets, widening split characters', () => {
		// "Hi José" → "Hi", " Jos", "é" split across two tokens of one byte each
		const text = 'Hi José';
		const tokens = ['Hi', 'ĠJos', 'Ã', '©'];
		expect(tokenOffsets(text, tokens)).toEqual([
			[0, 2],
			[2, 6],
			[6, 7],
			[6, 7],
		]);
	});

	it('gives special tokens no width and rejects tokens that do not add up', () => {
		expect(tokenOffsets('ab', [null, 'a', 'b'])).toEqual([
			[0, 0],
			[0, 1],
			[1, 2],
		]);
		expect(tokenOffsets('ab', ['a'])).toBeUndefined();
		expect(tokenOffsets('ab', ['abc'])).toBeUndefined();
	});

	it('handles emoji (surrogate pairs)', () => {
		const text = 'a😀b';
		const emoji = [...new TextEncoder().encode('😀')].length;
		expect(emoji).toBe(4);
		expect(tokenOffsets(text, ['a', 'ðŁĺ', 'Ģ', 'b'])).toEqual([
			[0, 1],
			[1, 3],
			[1, 3],
			[3, 4],
		]);
	});
});

describe('entities', () => {
	it('turns token spans into trimmed character spans', () => {
		const text = 'Hi Ann Lee, mail ann@x.io';
		const offsets: [number, number][] = [
			[0, 2],
			[2, 6],
			[6, 10],
			[10, 11],
			[11, 16],
			[16, 25],
		];
		const spans = [
			{ category: 'private_person', start: 1, end: 3 },
			{ category: 'private_email', start: 5, end: 6 },
			{ category: 'unknown', start: 0, end: 1 },
		];
		const entities = entitiesFrom(text, spans, offsets, [1, 0.9, 0.7, 1, 1, 0.5], 100);
		expect(entities.map((e) => [e.category, e.text, e.start, e.end])).toEqual([
			['private_person', 'Ann Lee', 103, 110],
			['private_email', 'ann@x.io', 117, 125],
		]);
		expect(entities[0]!.score).toBeCloseTo(0.8);
	});

	it('keeps the longer of two overlapping entities', () => {
		const e = (start: number, end: number): Entity => ({
			category: 'private_person',
			start,
			end,
			text: '',
			score: 1,
		});
		expect(mergeEntities([e(5, 8), e(0, 3), e(2, 10)])).toEqual([e(2, 10)]);
		expect(mergeEntities([e(4, 6), e(0, 3)])).toEqual([e(0, 3), e(4, 6)]);
	});
});

describe('applyRedactions', () => {
	const text = 'Ann met ann and Bob.';
	const entities: Entity[] = [
		{ category: 'private_person', start: 0, end: 3, text: 'Ann', score: 1 },
		{ category: 'private_person', start: 8, end: 11, text: 'ann', score: 1 },
		{ category: 'private_person', start: 16, end: 19, text: 'Bob', score: 1 },
	];

	it('numbers placeholders and reuses them for the same value', () => {
		expect(applyRedactions(text, entities, 'placeholder')).toBe('[PERSON_1] met [PERSON_1] and [PERSON_2].');
	});

	it('blacks out or labels', () => {
		expect(applyRedactions(text, entities, 'block')).toBe('███ met ███ and ███.');
		expect(applyRedactions(text, entities, 'label')).toBe('[PERSON] met [PERSON] and [PERSON].');
	});
});

describe('chunkText', () => {
	it('splits at paragraph, line or word boundaries and keeps offsets', () => {
		const text = 'aaaa bbbb\n\ncccc dddd eeee';
		const chunks = chunkText(text, 12);
		expect(chunks.map((c) => c.text).join('')).toBe(text);
		expect(chunks[0]).toEqual({ text: 'aaaa bbbb\n\n', start: 0 });
		for (const chunk of chunks)
			expect(text.slice(chunk.start, chunk.start + chunk.text.length)).toBe(chunk.text);
		expect(chunks.every((c) => c.text.length <= 12)).toBe(true);
	});

	it('cuts long words when it must', () => {
		expect(chunkText('x'.repeat(25), 10).map((c) => c.text.length)).toEqual([10, 10, 5]);
	});
});

describe('patternEntities', () => {
	it('maps pattern findings to the model categories', () => {
		const found = patternEntities('Write to jo@example.com, IBAN GB82 WEST 1234 5698 7654 32');
		expect(found.map((e) => [e.category, e.text])).toEqual([
			['private_email', 'jo@example.com'],
			['account_number', 'GB82 WEST 1234 5698 7654 32'],
		]);
	});
});
