import { describe, expect, it } from 'vitest';
import { convertBase, formatNumber, parseNumber } from './logic';

describe('number-base', () => {
	it('converts between the common bases', () => {
		expect(convertBase('255', 10, 2)).toBe('11111111');
		expect(convertBase('255', 10, 8)).toBe('377');
		expect(convertBase('255', 10, 16)).toBe('ff');
		expect(convertBase('ff', 16, 10)).toBe('255');
		expect(convertBase('zz', 36, 10)).toBe('1295');
		expect(convertBase('255', 10, 16, true)).toBe('FF');
	});

	it('ignores spaces, underscores, case and matching prefixes', () => {
		expect(parseNumber(' 1_000 000 ', 10)).toBe(1000000n);
		expect(parseNumber('0xDEAD_BEEF', 16)).toBe(0xdeadbeefn);
		expect(parseNumber('0b1010 1010', 2)).toBe(170n);
		expect(parseNumber('0o777', 8)).toBe(511n);
		// "0b1" is three ordinary hex digits, not a binary prefix.
		expect(parseNumber('0b1', 16)).toBe(0xb1n);
	});

	it('supports negative numbers', () => {
		expect(parseNumber('-0xff', 16)).toBe(-255n);
		expect(parseNumber('+42', 10)).toBe(42n);
		expect(formatNumber(-255n, 2)).toBe('-11111111');
		expect(convertBase('-0', 10, 16)).toBe('0');
	});

	it('handles values far beyond 2^53', () => {
		const big = '123456789012345678901234567890123456789012345678901234567890';
		expect(parseNumber(big, 10)).toBe(BigInt(big));
		expect(convertBase(convertBase(big, 10, 36), 36, 10)).toBe(big);
		expect(convertBase('f'.repeat(64), 16, 2)).toBe('1'.repeat(256));
	});

	it('returns null / blank for empty input', () => {
		expect(parseNumber('', 10)).toBeNull();
		expect(parseNumber('  _ ', 16)).toBeNull();
		expect(convertBase('', 10, 2)).toBe('');
	});

	it('rejects digits that do not belong to the base', () => {
		expect(() => parseNumber('102', 2)).toThrow(/"2" is not a valid digit in base 2/);
		expect(() => parseNumber('0x1f', 10)).toThrow(/"x" is not a valid digit in base 10/);
		expect(() => parseNumber('1.5', 10)).toThrow(/not a valid digit/);
		expect(() => parseNumber('-', 10)).toThrow(/at least one digit/);
		expect(() => parseNumber('0x', 16)).toThrow(/at least one digit/);
	});

	it('rejects bases outside 2–36', () => {
		expect(() => parseNumber('1', 1)).toThrow(/2 to 36/);
		expect(() => formatNumber(1n, 37)).toThrow(/2 to 36/);
		expect(() => parseNumber('1', 2.5)).toThrow(/2 to 36/);
	});
});
