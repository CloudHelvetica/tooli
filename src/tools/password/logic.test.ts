import { describe, expect, it } from 'vitest';
import {
	characterClasses,
	entropyBits,
	generatePassword,
	LOOKALIKES,
	randomInt,
	strengthLabel,
	type RandomBytes,
} from './logic';

/** Replays a fixed list of bytes, one per call. */
function replay(bytes: number[]): RandomBytes {
	let i = 0;
	return () => Uint8Array.of(bytes[i++ % bytes.length]!);
}

const ALL = { lowercase: true, uppercase: true, digits: true, symbols: true };

describe('password', () => {
	it('generates the requested length from the selected classes only', () => {
		expect(generatePassword({ length: 32, lowercase: true })).toMatch(/^[a-z]{32}$/);
		expect(generatePassword({ length: 128, digits: true, uppercase: true })).toMatch(/^[A-Z0-9]{128}$/);
	});

	it('always includes at least one character of every selected class', () => {
		for (let i = 0; i < 200; i++) {
			const password = generatePassword({ length: 4, ...ALL });
			expect(password).toHaveLength(4);
			expect(password).toMatch(/[a-z]/);
			expect(password).toMatch(/[A-Z]/);
			expect(password).toMatch(/[0-9]/);
			expect(password).toMatch(/[^a-zA-Z0-9]/);
		}
	});

	it('can exclude look-alike characters', () => {
		const options = { length: 128, ...ALL, excludeLookalikes: true };
		expect(characterClasses(options).join('')).not.toMatch(/[O0Il1]/);
		for (let i = 0; i < 20; i++) {
			const password = generatePassword(options);
			for (const c of LOOKALIKES) expect(password).not.toContain(c);
		}
	});

	it('uses rejection sampling instead of modulo', () => {
		// For max = 10 only bytes below 250 are usable: 255 and 250 must be skipped, not wrapped.
		expect(randomInt(10, replay([255, 250, 249]))).toBe(9);
		expect(randomInt(10, replay([13]))).toBe(3);
		expect(randomInt(256, replay([255]))).toBe(255);
		expect(() => randomInt(10, replay([255]))).toThrow(/usable value/);
		const counts = new Array<number>(3).fill(0);
		const cycle = replay(Array.from({ length: 256 }, (_, i) => i));
		for (let i = 0; i < 255; i++) counts[randomInt(3, cycle)]!++;
		expect(counts).toEqual([85, 85, 85]);
	});

	it('is deterministic with an injected random source', () => {
		const a = generatePassword({ length: 12, ...ALL }, replay([1, 2, 3, 5, 8, 13, 21, 34, 55]));
		const b = generatePassword({ length: 12, ...ALL }, replay([1, 2, 3, 5, 8, 13, 21, 34, 55]));
		expect(a).toBe(b);
	});

	it('reports entropy and strength', () => {
		expect(entropyBits({ length: 8, digits: true })).toBeCloseTo(8 * Math.log2(10), 10);
		expect(entropyBits({ length: 20, ...ALL })).toBeCloseTo(20 * Math.log2(89), 10);
		expect(strengthLabel(entropyBits({ length: 4, digits: true }))).toBe('Very weak');
		expect(strengthLabel(entropyBits({ length: 8, lowercase: true, digits: true }))).toBe('Fair');
		expect(strengthLabel(entropyBits({ length: 20, ...ALL }))).toBe('Very strong');
	});

	it('rejects invalid options', () => {
		expect(() => generatePassword({ length: 16 })).toThrow(/at least one character type/);
		expect(() => generatePassword({ length: 3, lowercase: true })).toThrow(/between 4 and 128/);
		expect(() => generatePassword({ length: 129, lowercase: true })).toThrow(/between 4 and 128/);
		expect(() => entropyBits({ length: 12.5, lowercase: true })).toThrow(/whole number/);
	});
});
