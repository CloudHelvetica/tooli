import { describe, expect, it } from 'vitest';
import {
	clampRange,
	formatLength,
	formatTime,
	initialRange,
	keyStep,
	moveHandle,
	parseTime,
	percentAt,
	thumbnailTimes,
	timeAtPosition,
} from './media-time';

describe('formatTime', () => {
	it('writes minutes and seconds, with hours only when needed', () => {
		expect(formatTime(0)).toBe('0:00.00');
		expect(formatTime(62.5)).toBe('1:02.50');
		expect(formatTime(3723.25)).toBe('1:02:03.25');
		expect(formatTime(3723.25, 0)).toBe('1:02:03');
		expect(formatTime(1.2345, 3)).toBe('0:01.235');
	});

	it('carries rounding into the next unit', () => {
		expect(formatTime(59.999)).toBe('1:00.00');
		expect(formatTime(3599.996)).toBe('1:00:00.00');
	});

	it('never shows negative or invalid times', () => {
		expect(formatTime(-3)).toBe('0:00.00');
		expect(formatTime(Number.NaN)).toBe('0:00.00');
	});

	it('round-trips through parseTime', () => {
		for (const t of [0, 0.05, 1.5, 59.99, 61, 600.25, 3600, 7322.75]) {
			expect(parseTime(formatTime(t))).toBeCloseTo(t, 2);
		}
	});
});

describe('parseTime', () => {
	it('reads seconds, m:ss and h:mm:ss', () => {
		expect(parseTime('90')).toBe(90);
		expect(parseTime(' 90.5 ')).toBe(90.5);
		expect(parseTime('1:30')).toBe(90);
		expect(parseTime('1:30.25')).toBe(90.25);
		expect(parseTime('01:02:03.5')).toBe(3723.5);
		expect(parseTime('0:05,5')).toBe(5.5);
	});

	it('reads unit forms', () => {
		expect(parseTime('1m30s')).toBe(90);
		expect(parseTime('2.5s')).toBe(2.5);
		expect(parseTime('1h 2m')).toBe(3720);
		expect(parseTime('3 min')).toBe(180);
	});

	it('rejects anything else with a readable message', () => {
		expect(() => parseTime('')).toThrow('Enter a time');
		expect(() => parseTime('abc')).toThrow(`"abc" isn't a time`);
		expect(() => parseTime('-5')).toThrow("isn't a time");
		expect(() => parseTime('1:2:3:4')).toThrow("isn't a time");
		expect(() => parseTime('1.5:30')).toThrow("isn't a time");
		expect(() => parseTime('1:75')).toThrow('more than 59');
	});
});

describe('formatLength', () => {
	it('uses the largest sensible units', () => {
		expect(formatLength(0.8)).toBe('0.8 s');
		expect(formatLength(4.256)).toBe('4.26 s');
		expect(formatLength(12.54)).toBe('12.5 s');
		expect(formatLength(65)).toBe('1 min 5 s');
		expect(formatLength(120)).toBe('2 min');
		expect(formatLength(3720)).toBe('1 h 2 min');
		expect(formatLength(-1)).toBe('—');
	});
});

describe('clampRange', () => {
	it('keeps the range inside the media and in order', () => {
		expect(clampRange({ start: -2, end: 50 }, 30)).toEqual({ start: 0, end: 30 });
		expect(clampRange({ start: 20, end: 10 }, 30)).toEqual({ start: 10, end: 20 });
	});

	it('enforces a minimum length, moving the start back at the very end', () => {
		expect(clampRange({ start: 5, end: 5 }, 30, 1)).toEqual({ start: 5, end: 6 });
		expect(clampRange({ start: 30, end: 30 }, 30, 1)).toEqual({ start: 29, end: 30 });
	});

	it('selects all of media shorter than the minimum', () => {
		expect(clampRange({ start: 0, end: 0 }, 0.05, 0.1)).toEqual({ start: 0, end: 0.05 });
	});

	it('treats missing values as the ends', () => {
		expect(clampRange({ start: Number.NaN, end: Number.NaN }, 12)).toEqual({ start: 0, end: 12 });
	});
});

describe('moveHandle', () => {
	const range = { start: 10, end: 20 };

	it('moves one end and leaves the other', () => {
		expect(moveHandle(range, 'start', 4, 60)).toEqual({ start: 4, end: 20 });
		expect(moveHandle(range, 'end', 42, 60)).toEqual({ start: 10, end: 42 });
	});

	it('stops short of the other handle and at the ends of the media', () => {
		expect(moveHandle(range, 'start', 25, 60, 0.5)).toEqual({ start: 19.5, end: 20 });
		expect(moveHandle(range, 'end', 3, 60, 0.5)).toEqual({ start: 10, end: 10.5 });
		expect(moveHandle(range, 'start', -Infinity, 60)).toEqual({ start: 0, end: 20 });
		expect(moveHandle(range, 'end', Infinity, 60)).toEqual({ start: 10, end: 60 });
	});
});

describe('track positions', () => {
	it('maps pixels to times and back', () => {
		expect(timeAtPosition(150, 100, 200, 60)).toBe(15);
		expect(timeAtPosition(50, 100, 200, 60)).toBe(0);
		expect(timeAtPosition(400, 100, 200, 60)).toBe(60);
		expect(timeAtPosition(150, 100, 0, 60)).toBe(0);
		expect(percentAt(15, 60)).toBe(25);
		expect(percentAt(90, 60)).toBe(100);
		expect(percentAt(1, 0)).toBe(0);
	});
});

describe('keyStep', () => {
	it('steps a frame, a second or a tenth of the media', () => {
		expect(keyStep('ArrowRight', false, 60, 25)).toBeCloseTo(0.04);
		expect(keyStep('ArrowLeft', false, 60)).toBe(-0.1);
		expect(keyStep('ArrowUp', true, 60)).toBe(1);
		expect(keyStep('PageUp', false, 600)).toBe(60);
		expect(keyStep('PageDown', false, 20)).toBe(-5);
		expect(keyStep('Home', false, 20)).toBe(-Infinity);
		expect(keyStep('End', false, 20)).toBe(Infinity);
		expect(keyStep('a', false, 20)).toBeNull();
	});
});

describe('thumbnailTimes and initialRange', () => {
	it('samples the middle of equal slices', () => {
		expect(thumbnailTimes(10, 5)).toEqual([1, 3, 5, 7, 9]);
		expect(thumbnailTimes(10, 2, 2)).toEqual([4, 8]);
		expect(thumbnailTimes(0, 5)).toEqual([]);
	});

	it('selects the whole file, or its start', () => {
		expect(initialRange(30)).toEqual({ start: 0, end: 30 });
		expect(initialRange(30, 5)).toEqual({ start: 0, end: 5 });
	});
});
