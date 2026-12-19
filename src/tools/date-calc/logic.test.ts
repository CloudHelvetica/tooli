import { describe, expect, it } from 'vitest';
import {
	addMonths,
	addToDate,
	countWorkdays,
	describeParts,
	difference,
	isoWeek,
	parseHolidays,
	toDays,
	weekday,
} from './logic';

describe('dates', () => {
	it('parses and validates dates', () => {
		expect(toDays('1970-01-02')).toBe(1);
		expect(weekday(toDays('2026-12-19'))).toBe(6);
		expect(() => toDays('2026-02-30')).toThrow(/real date/);
		expect(() => toDays('')).toThrow(/Enter a date/);
	});
	it('adds months without spilling into the next month', () => {
		expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
		expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
		expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
		expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
	});
});

describe('difference', () => {
	it('splits into years, months and days', () => {
		const d = difference('2024-02-29', '2026-12-19');
		expect([d.years, d.months, d.days]).toEqual([2, 9, 20]);
		expect(d.totalDays).toBe(1024);
		expect([d.weeks, d.weekRemainder]).toEqual([146, 2]);
	});
	it('counts working days, with the end date if asked', () => {
		// Monday 14 to Friday 18 December 2026.
		expect(difference('2026-12-14', '2026-12-18').workdays).toBe(4);
		const leave = difference('2026-12-14', '2026-12-18', true);
		expect(leave.totalDays).toBe(5);
		expect(leave.workdays).toBe(5);
		expect(difference('2026-12-14', '2026-12-28', true).weekendDays).toBe(4);
	});
	it('leaves out holidays', () => {
		const { days } = parseHolidays('2026-12-25, 2026-12-26\n2026-12-28');
		// 26 December 2026 is a Saturday, so only two weekdays are lost.
		expect(difference('2026-12-21', '2027-01-01', false, days).workdays).toBe(7);
	});
	it('is negative when the end comes first', () => {
		expect(difference('2026-12-19', '2026-12-01').totalDays).toBe(-18);
		expect(difference('2026-12-19', '2026-12-19').totalDays).toBe(0);
	});
});

describe('countWorkdays', () => {
	it('matches counting day by day', () => {
		const from = toDays('2026-01-01');
		for (let len = 0; len < 30; len++) {
			let slow = 0;
			for (let d = from; d <= from + len; d++) if (weekday(d) % 6 !== 0) slow++;
			expect(countWorkdays(from, from + len)).toBe(slow);
		}
	});
});

describe('addToDate', () => {
	it('adds each unit', () => {
		expect(addToDate('2026-12-19', 30, 'days')).toBe('2027-01-18');
		expect(addToDate('2026-12-19', -2, 'weeks')).toBe('2026-12-05');
		expect(addToDate('2024-02-29', 1, 'years')).toBe('2025-02-28');
		// Friday + 1 working day = Monday.
		expect(addToDate('2026-12-18', 1, 'workdays')).toBe('2026-12-21');
		expect(addToDate('2026-12-21', -1, 'workdays')).toBe('2026-12-18');
		expect(addToDate('2026-12-24', 1, 'workdays', parseHolidays('2026-12-25').days)).toBe('2026-12-28');
		expect(() => addToDate('2026-12-19', 1.5, 'days')).toThrow(/whole number/);
	});
});

describe('helpers', () => {
	it('describes parts', () => {
		expect(
			describeParts([
				[2, 'year'],
				[0, 'month'],
				[1, 'day'],
			]),
		).toBe('2 years and 1 day');
		expect(describeParts([[0, 'day']])).toBe('Same day');
	});
	it('finds ISO weeks', () => {
		expect(isoWeek('2026-12-19')).toEqual({ week: 51, year: 2026 });
		expect(isoWeek('2027-01-01')).toEqual({ week: 53, year: 2026 });
		expect(isoWeek('2026-01-01')).toEqual({ week: 1, year: 2026 });
	});
	it('reports dates it can’t read', () => {
		expect(parseHolidays('2026-12-25\nxmas').invalid).toEqual(['xmas']);
	});
});
