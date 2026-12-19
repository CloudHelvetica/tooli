import { describe, expect, it } from 'vitest';
import { convert, formatNumber, parseNumber, percent, QUANTITIES } from './logic';

describe('unit-convert', () => {
	it('converts linear units', () => {
		expect(convert(1, 'length', 'in', 'cm')).toBeCloseTo(2.54, 10);
		expect(convert(1, 'length', 'mi', 'km')).toBeCloseTo(1.609344, 10);
		expect(convert(1, 'mass', 'kg', 'lb')).toBeCloseTo(2.20462262, 6);
		expect(convert(1, 'mass', 'st', 'lb')).toBeCloseTo(14, 8);
		expect(convert(1, 'data', 'GiB', 'MB')).toBeCloseTo(1073.741824, 8);
		expect(convert(100, 'speed', 'kph', 'mph')).toBeCloseTo(62.1371192, 6);
	});
	it('converts temperature and fuel economy', () => {
		expect(convert(100, 'temperature', 'c', 'f')).toBeCloseTo(212, 10);
		expect(convert(-40, 'temperature', 'f', 'c')).toBeCloseTo(-40, 10);
		expect(convert(0, 'temperature', 'c', 'k')).toBeCloseTo(273.15, 10);
		expect(convert(5, 'fuel', 'l100', 'mpg')).toBeCloseTo(47.04, 2);
	});
	it('converts to the same unit unchanged', () => {
		for (const q of QUANTITIES)
			for (const u of q.units) expect(convert(7, q.id, u.id, u.id)).toBeCloseTo(7, 9);
	});
	it('parses and formats numbers', () => {
		expect(parseNumber(' 1,234.5 ')).toBe(1234.5);
		expect(parseNumber('+3e2')).toBe(300);
		expect(() => parseNumber('abc')).toThrow();
		expect(() => parseNumber('')).toThrow();
		expect(formatNumber(2.5400000000001)).toBe('2.54');
		expect(formatNumber(1234567.891)).toBe('1,234,567.891');
		expect(formatNumber(0)).toBe('0');
	});
	it('calculates percentages', () => {
		expect(percent('of', 15, 80).value).toBe(12);
		expect(percent('is-what', 12, 80).value).toBe(15);
		expect(percent('change', 80, 100).value).toBe(25);
		expect(percent('change', 100, 80).sentence).toMatch(/decrease of 20%/);
		expect(percent('increase', 100, 20).value).toBeCloseTo(120);
		expect(percent('decrease', 50, 10).sentence).toBe('50 less 10% is 45 (you save 5)');
		expect(() => percent('is-what', 1, 0)).toThrow();
		expect(() => percent('change', 0, 5)).toThrow();
	});
});
