import { describe, expect, it } from 'vitest';
import { CLASSES, searchStatuses, statusClass, STATUSES } from './logic';

const codes = (query: string) => searchStatuses(query).map((s) => s.code);

describe('http-status', () => {
	it('has unique, sorted codes including the well-known oddities', () => {
		const all = STATUSES.map((s) => s.code);
		expect(new Set(all).size).toBe(all.length);
		expect([...all].sort((a, b) => a - b)).toEqual(all);
		for (const code of [100, 200, 301, 404, 418, 422, 425, 429, 451, 500, 511]) expect(all).toContain(code);
		for (const status of STATUSES) {
			expect(status.name).not.toBe('');
			expect(status.description).not.toBe('');
			expect(statusClass(status.code) in CLASSES).toBe(true);
		}
	});

	it('returns everything for an empty query', () => {
		expect(searchStatuses('')).toHaveLength(STATUSES.length);
		expect(searchStatuses('   ')).toHaveLength(STATUSES.length);
	});

	it('matches codes by prefix and class wildcard', () => {
		expect(codes('404')).toEqual([404]);
		expect(codes('41')).toEqual([410, 411, 412, 413, 414, 415, 416, 417, 418]);
		expect(codes('1xx')).toEqual([100, 101, 102, 103]);
		expect(codes('50x')).toEqual([500, 501, 502, 503, 504, 505, 506, 507, 508]);
		expect(codes('5').every((code) => code >= 500)).toBe(true);
	});

	it('matches names and descriptions case-insensitively', () => {
		expect(codes('TEAPOT')).toEqual([418]);
		expect(codes('rate limited')).toEqual([429]);
		expect(codes('gateway')).toEqual([502, 504]);
	});

	it('requires every word to match', () => {
		expect(codes('3xx permanent')).toEqual([301, 308]);
		expect(codes('4xx gateway')).toEqual([]);
		expect(codes('no such status')).toEqual([]);
	});

	it('classifies codes and rejects out-of-range ones', () => {
		expect(statusClass(204)).toBe('2xx');
		expect(statusClass(599)).toBe('5xx');
		expect(() => statusClass(99)).toThrow(/not a valid HTTP status code/);
		expect(() => statusClass(600)).toThrow(/not a valid HTTP status code/);
	});
});
