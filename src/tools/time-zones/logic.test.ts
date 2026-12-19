import { describe, expect, it } from 'vitest';
import {
	cityName,
	formatOffset,
	hourKind,
	isValidZone,
	plannerRows,
	searchZones,
	sharedWorkingHours,
	wallTime,
	zonedToInstant,
	zoneOffset,
} from './logic';

const ZONES = [
	'Europe/London',
	'America/New_York',
	'America/Los_Angeles',
	'Asia/Kolkata',
	'Asia/Tokyo',
	'Europe/Zurich',
	'Australia/Sydney',
];

describe('offsets', () => {
	it('follows daylight saving', () => {
		expect(zoneOffset('Europe/London', Date.UTC(2026, 0, 15))).toBe(0);
		expect(zoneOffset('Europe/London', Date.UTC(2026, 6, 15))).toBe(60);
		expect(zoneOffset('America/New_York', Date.UTC(2026, 0, 15))).toBe(-300);
		expect(zoneOffset('Asia/Kolkata', Date.UTC(2026, 0, 15))).toBe(330);
		expect(zoneOffset('Australia/Sydney', Date.UTC(2026, 0, 15))).toBe(660);
	});
	it('formats offsets', () => {
		expect(formatOffset(0)).toBe('UTC');
		expect(formatOffset(330)).toBe('UTC+5:30');
		expect(formatOffset(-300)).toBe('UTC−5');
	});
});

describe('zonedToInstant', () => {
	it('converts a wall-clock time to an instant', () => {
		expect(zonedToInstant('2026-07-01', '09:00', 'Europe/London')).toBe(Date.UTC(2026, 6, 1, 8));
		expect(zonedToInstant('2026-01-01', '09:00', 'America/New_York')).toBe(Date.UTC(2026, 0, 1, 14));
		expect(zonedToInstant('2026-01-01', '00:30', 'Asia/Kolkata')).toBe(Date.UTC(2025, 11, 31, 19));
	});
	it('handles daylight-saving changes', () => {
		// London skips 01:00–02:00 on 29 March 2026: 01:30 becomes 02:30 BST, which is 01:30 UTC.
		const skipped = zonedToInstant('2026-03-29', '01:30', 'Europe/London');
		expect(wallTime('Europe/London', skipped).hour).toBe(2);
		// The day after the change, times are an hour ahead of UTC.
		expect(zonedToInstant('2026-03-30', '09:00', 'Europe/London')).toBe(Date.UTC(2026, 2, 30, 8));
	});
	it('rejects missing input', () => {
		expect(() => zonedToInstant('', '09:00', 'Europe/London')).toThrow(/date and time/);
	});
});

describe('searchZones', () => {
	it('finds zones by city and alias', () => {
		expect(searchZones('london', ZONES)[0]).toBe('Europe/London');
		expect(searchZones('San Francisco', ZONES)[0]).toBe('America/Los_Angeles');
		expect(searchZones('mumbai', ZONES)[0]).toBe('Asia/Kolkata');
		expect(searchZones('tok', ZONES)).toEqual(['Asia/Tokyo']);
		expect(searchZones('america', ZONES)).toEqual(['America/Los_Angeles', 'America/New_York']);
		expect(searchZones('utc', ZONES)).toEqual(['Etc/UTC']);
		expect(searchZones('', ZONES)).toEqual([]);
		// Chrome lists Asia/Calcutta rather than Asia/Kolkata.
		expect(searchZones('mumbai', ['Asia/Calcutta'])[0]).toBe('Asia/Kolkata');
	});
	it('names cities', () => {
		expect(cityName('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
		expect(isValidZone('Europe/Zurich')).toBe(true);
		expect(isValidZone('Mars/Olympus')).toBe(false);
	});
});

describe('planner', () => {
	it('classifies hours', () => {
		expect(hourKind(10, 2)).toBe('work');
		expect(hourKind(10, 6)).toBe('edge');
		expect(hourKind(8, 2)).toBe('edge');
		expect(hourKind(23, 2)).toBe('night');
	});
	it('lines up the hours of each zone and finds the overlap', () => {
		const rows = plannerRows('2026-01-14', 'Europe/London', [
			'Europe/London',
			'America/New_York',
			'Asia/Tokyo',
		]);
		expect(rows[0].hours[0]).toMatchObject({ hour: 0, dayShift: 0 });
		expect(rows[1].hours[0]).toMatchObject({ hour: 19, dayShift: -1 });
		expect(rows[2].hours[20]).toMatchObject({ hour: 5, dayShift: 1 });
		// London and New York share 14:00–17:00 London time; Tokyo is asleep then.
		expect(sharedWorkingHours(rows.slice(0, 2))).toEqual([14, 15, 16]);
		expect(sharedWorkingHours(rows)).toEqual([]);
	});
});
