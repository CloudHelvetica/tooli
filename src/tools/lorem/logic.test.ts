import { describe, expect, it } from 'vitest';
import { generateLorem, type Rng } from './logic';

/** Deterministic RNG (mulberry32). */
function seeded(seed: number): Rng {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe('lorem', () => {
	it('generates the exact number of words', () => {
		const text = generateLorem({ unit: 'words', count: 37, rng: seeded(1) });
		expect(text.split(' ')).toHaveLength(37);
		expect(text).toMatch(/^[a-z ]+$/);
		expect(generateLorem({ unit: 'words', count: 1000, rng: seeded(2) }).split(' ')).toHaveLength(1000);
	});

	it('generates the exact number of sentences', () => {
		const text = generateLorem({ unit: 'sentences', count: 9, rng: seeded(3) });
		const sentences = text.split(/(?<=\.) /);
		expect(sentences).toHaveLength(9);
		for (const s of sentences) {
			expect(s).toMatch(/^[A-Z][a-z, ]+\.$/);
			const words = s.split(' ').length;
			expect(words).toBeGreaterThanOrEqual(6);
			expect(words).toBeLessThanOrEqual(14);
		}
	});

	it('generates the exact number of paragraphs', () => {
		const paragraphs = generateLorem({ unit: 'paragraphs', count: 5, rng: seeded(4) }).split('\n\n');
		expect(paragraphs).toHaveLength(5);
		for (const p of paragraphs) {
			const sentences = p.split(/(?<=\.) /).length;
			expect(sentences).toBeGreaterThanOrEqual(3);
			expect(sentences).toBeLessThanOrEqual(7);
			expect(p).not.toMatch(/\n| {2}|,\./);
		}
	});

	it('can start with the classic opening', () => {
		for (const unit of ['paragraphs', 'sentences', 'words'] as const) {
			const text = generateLorem({ unit, count: 8, startWithLorem: true, rng: seeded(5) });
			expect(text.startsWith('Lorem ipsum dolor sit amet')).toBe(true);
		}
		expect(generateLorem({ unit: 'words', count: 3, startWithLorem: true })).toBe('Lorem ipsum dolor');
		expect(
			generateLorem({ unit: 'words', count: 8, startWithLorem: true, rng: seeded(5) }).split(' '),
		).toHaveLength(8);
	});

	it('is deterministic for a given RNG and varies between seeds', () => {
		const a = generateLorem({ unit: 'paragraphs', count: 3, rng: seeded(42) });
		expect(generateLorem({ unit: 'paragraphs', count: 3, rng: seeded(42) })).toBe(a);
		expect(generateLorem({ unit: 'paragraphs', count: 3, rng: seeded(43) })).not.toBe(a);
	});

	it('copes with degenerate RNGs', () => {
		expect(generateLorem({ unit: 'sentences', count: 2, rng: () => 0.999999999 })).toMatch(/\.$/);
		expect(generateLorem({ unit: 'paragraphs', count: 1, rng: () => 1 })).toMatch(/\.$/);
	});

	it('rejects invalid counts and units', () => {
		expect(() => generateLorem({ unit: 'words', count: 0 })).toThrow(/between 1 and 1000/);
		expect(() => generateLorem({ unit: 'words', count: 1001 })).toThrow(/between 1 and 1000/);
		expect(() => generateLorem({ unit: 'words', count: 2.5 })).toThrow(/whole number/);
		expect(() => generateLorem({ unit: 'chapters' as never, count: 1 })).toThrow(/Unknown unit/);
	});
});
