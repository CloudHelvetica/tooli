import { describe, expect, it } from 'vitest';
import { expandMacro, monthRuns, nextRuns, parseCron } from './logic';

const iso = (dates: Date[]) => dates.map((d) => d.toISOString().slice(0, 16).replace('T', ' '));
const utc = { utc: true };
// Saturday 5 December 2026, 10:07:30 UTC
const START = new Date('2026-12-05T10:07:30Z');

describe('cron', () => {
	it('parses stars, lists, ranges, steps and names', () => {
		const s = parseCron('*/15 9-17 1,15 jan-mar MON-FRI');
		expect([...s.minutes]).toEqual([0, 15, 30, 45]);
		expect([...s.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
		expect([...s.daysOfMonth]).toEqual([1, 15]);
		expect([...s.months]).toEqual([1, 2, 3]);
		expect([...s.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
		expect([...parseCron('5/20 0-23/6 * * 7').minutes]).toEqual([5, 25, 45]);
		expect([...parseCron('0 0 * * 7').daysOfWeek]).toEqual([0]);
		expect(parseCron('* * * * *').daysOfWeek.size).toBe(7);
	});

	it('rejects malformed expressions with a helpful message', () => {
		expect(() => parseCron('')).toThrow(/Enter a cron expression/);
		expect(() => parseCron('* * * *')).toThrow(/Expected 5 fields.*found 4/);
		expect(() => parseCron('60 * * * *')).toThrow(/Minute field: 60 is out of range/);
		expect(() => parseCron('* * * foo *')).toThrow(/Month field: "foo"/);
		expect(() => parseCron('*/0 * * * *')).toThrow(/step/);
		expect(() => parseCron('* 5-2 * * *')).toThrow(/backwards/);
		expect(() => parseCron('@fortnightly')).toThrow(/Unknown shortcut/);
	});

	it('computes the next runs from a fixed start', () => {
		// Start is a Saturday, so the weekday schedule resumes on Monday.
		expect(iso(nextRuns('*/15 9-17 * * 1-5', START, 5, utc))).toEqual([
			'2026-12-07 09:00',
			'2026-12-07 09:15',
			'2026-12-07 09:30',
			'2026-12-07 09:45',
			'2026-12-07 10:00',
		]);
		expect(iso(nextRuns('* * * * *', START, 2, utc))).toEqual(['2026-12-05 10:08', '2026-12-05 10:09']);
	});

	it('is strictly after the start and rolls over years', () => {
		const onTheMinute = new Date('2026-12-05T10:00:00Z');
		expect(iso(nextRuns('0 10 * * *', onTheMinute, 1, utc))).toEqual(['2026-12-06 10:00']);
		expect(iso(nextRuns('30 6 1 jan *', START, 2, utc))).toEqual(['2027-01-01 06:30', '2028-01-01 06:30']);
	});

	it('uses OR when both day fields are restricted, AND otherwise', () => {
		// 13th of the month OR any Friday
		expect(iso(nextRuns('0 0 13 * FRI', START, 4, utc))).toEqual([
			'2026-12-11 00:00',
			'2026-12-13 00:00',
			'2026-12-18 00:00',
			'2026-12-25 00:00',
		]);
		expect(iso(nextRuns('0 0 * * FRI', START, 2, utc))).toEqual(['2026-12-11 00:00', '2026-12-18 00:00']);
		expect(iso(nextRuns('0 0 13 * *', START, 2, utc))).toEqual(['2026-12-13 00:00', '2027-01-13 00:00']);
	});

	it('finds leap days and detects schedules that never run', () => {
		expect(iso(nextRuns('0 12 29 2 *', START, 2, utc))).toEqual(['2028-02-29 12:00', '2032-02-29 12:00']);
		expect(() => nextRuns('0 0 31 2 *', START, 5, utc)).toThrow(/never runs/);
	});

	it('expands macros', () => {
		expect(expandMacro(' @Daily ')).toBe('0 0 * * *');
		expect(expandMacro('*/5  *  * * *')).toBe('*/5 * * * *');
		expect(iso(nextRuns('@weekly', START, 1, utc))).toEqual(['2026-12-06 00:00']);
	});

	it('works in local time too', () => {
		const [next] = nextRuns('30 14 * * *', new Date(2026, 11, 5, 10, 0), 1);
		expect(next).toEqual(new Date(2026, 11, 5, 14, 30));
	});

	it('lists the runs of every day in a month', () => {
		const december = monthRuns('30 6,18 * * MON', 2026, 11, utc);
		expect(december).toHaveLength(31);
		expect(december[0]).toEqual({ day: 1, weekday: 2, runs: [] });
		expect(december.filter((d) => d.runs.length).map((d) => d.day)).toEqual([7, 14, 21, 28]);
		expect(iso(december[6]!.runs)).toEqual(['2026-12-07 06:30', '2026-12-07 18:30']);
		expect(monthRuns('0 0 * 1 *', 2026, 1, utc).every((d) => d.runs.length === 0)).toBe(true);
		expect(monthRuns('* * * * *', 2028, 1, utc)).toHaveLength(29);
		expect(monthRuns('* * * * *', 2028, 1, utc)[0]!.runs).toHaveLength(1440);
	});

	it('agrees with the next runs across a month', () => {
		const from = new Date('2026-12-31T23:59:00Z');
		const month = monthRuns('15 */5 1-7 * FRI', 2027, 0, utc).flatMap((d) => d.runs);
		expect(iso(month)).toEqual(iso(nextRuns('15 */5 1-7 * FRI', from, month.length, utc)));
	});
});
