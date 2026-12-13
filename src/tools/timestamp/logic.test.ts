import { describe, expect, it } from 'vitest';
import { detectUnit, formatAll, isoWeek, parseInput, relativeTime } from './logic';

const T = 1700000000000; // 2023-11-14T22:13:20Z

describe('timestamp', () => {
	it('auto-detects the unit by magnitude', () => {
		expect(parseInput('1700000000')).toEqual({ ms: T, detected: 'seconds' });
		expect(parseInput('1700000000000')).toEqual({ ms: T, detected: 'milliseconds' });
		expect(parseInput('1700000000000000')).toEqual({ ms: T, detected: 'microseconds' });
		expect(parseInput('1700000000000000000')).toEqual({ ms: T, detected: 'nanoseconds' });
		expect(detectUnit(0)).toBe('seconds');
	});

	it('handles negative, fractional and separated numbers', () => {
		expect(parseInput('-86400')).toEqual({ ms: -86400000, detected: 'seconds' });
		expect(parseInput('1700000000.5').ms).toBe(T + 500);
		expect(parseInput(' 1_700_000_000 ').ms).toBe(T);
		expect(parseInput('1700000000123456789').ms).toBeCloseTo(T + 123.457, 3);
	});

	it('parses date strings', () => {
		expect(parseInput('2023-11-14T22:13:20Z')).toEqual({ ms: T, detected: 'date' });
		expect(parseInput('2023-11-14T23:13:20+01:00').ms).toBe(T);
		expect(parseInput('Tue, 14 Nov 2023 22:13:20 GMT').ms).toBe(T);
	});

	it('rejects bad input', () => {
		expect(() => parseInput('  ')).toThrow(/Enter a Unix timestamp/);
		expect(() => parseInput('not a date')).toThrow(/Could not read/);
		expect(() => parseInput('99999999999999999999999')).toThrow(/outside the range/);
	});

	it('formats every representation', () => {
		const out = formatAll(T, T + 3 * 3600 * 1000, { locale: 'en-US', timeZone: 'UTC' });
		expect(out.seconds).toBe('1700000000');
		expect(out.millis).toBe('1700000000000');
		expect(out.iso).toBe('2023-11-14T22:13:20.000Z');
		expect(out.utc).toBe('Tue, 14 Nov 2023 22:13:20 GMT');
		expect(out.local).toContain('Tuesday, November 14, 2023');
		expect(out.relative).toBe('3 hours ago');
		expect(out.week).toBe('Tuesday, week 46 of 2023');
	});

	it('uses the requested time zone for local outputs', () => {
		const out = formatAll(T, T, { locale: 'en-US', timeZone: 'Asia/Tokyo' });
		expect(out.local).toContain('Wednesday, November 15, 2023');
		expect(out.week).toBe('Wednesday, week 46 of 2023');
		expect(formatAll(-1, 0, { timeZone: 'UTC' }).seconds).toBe('-1');
	});

	it('describes relative times', () => {
		expect(relativeTime(T, T)).toBe('now');
		expect(relativeTime(T - 45_000, T)).toBe('45 seconds ago');
		expect(relativeTime(T + 2 * 86400_000, T)).toBe('in 2 days');
		expect(relativeTime(T - 86400_000, T)).toBe('yesterday');
		expect(relativeTime(T - 400 * 86400_000, T)).toBe('last year');
		expect(relativeTime(T + 5 * 365.25 * 86400_000, T)).toBe('in 5 years');
	});

	it('computes ISO week numbers across year boundaries', () => {
		expect(isoWeek(2021, 1, 3)).toEqual({ week: 53, year: 2020 });
		expect(isoWeek(2024, 12, 30)).toEqual({ week: 1, year: 2025 });
		expect(isoWeek(2026, 12, 5)).toEqual({ week: 49, year: 2026 });
	});
});
