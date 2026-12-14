import { describe, expect, it } from 'vitest';
import {
	checkOptions,
	defaultWidth,
	estimateGifBytes,
	frameSchedule,
	gifSettings,
	gifSize,
	measuredEstimate,
	measurePairs,
	MAX_FRAMES,
	outputName,
	repeatValue,
	sampleIndices,
	widthChoices,
	type GifOptions,
} from './logic';

const options = (overrides: Partial<GifOptions> = {}): GifOptions => ({
	range: { start: 2, end: 5 },
	fps: 10,
	width: 320,
	speed: 1,
	loop: 'forever',
	dither: 'ordered',
	colors: 256,
	palette: 'global',
	optimize: true,
	...overrides,
});

describe('repeatValue', () => {
	it('maps the loop choice to the NETSCAPE loop count', () => {
		expect(repeatValue('forever')).toBe(0);
		expect(repeatValue('once')).toBe(-1);
		expect(repeatValue('2')).toBe(1);
		expect(repeatValue('5')).toBe(4);
	});
});

describe('gifSize', () => {
	const hd = { width: 1920, height: 1080 };

	it('keeps the shape', () => {
		expect(gifSize(hd, 480)).toEqual({ width: 480, height: 270 });
		expect(gifSize({ width: 640, height: 480 }, 320)).toEqual({ width: 320, height: 240 });
	});

	it('never enlarges, and 0 keeps the video width up to the limit', () => {
		expect(gifSize({ width: 300, height: 200 }, 480)).toEqual({ width: 300, height: 200 });
		expect(gifSize({ width: 300, height: 200 }, 0)).toEqual({ width: 300, height: 200 });
		expect(gifSize({ width: 3840, height: 2160 }, 0)).toEqual({ width: 1920, height: 1080 });
	});

	it('keeps at least one pixel for extreme shapes', () => {
		expect(gifSize({ width: 4000, height: 2 }, 120)).toEqual({ width: 120, height: 1 });
	});
});

describe('widthChoices', () => {
	it('offers the standard widths below the video and the video itself', () => {
		const choices = widthChoices({ width: 640, height: 360 });
		expect(choices.map((c) => c.value)).toEqual([120, 160, 240, 320, 400, 480, 0]);
		expect(choices.at(-1)!.label).toBe('640 × 360 (original)');
		expect(choices[3]!.label).toBe('320 × 180');
	});

	it('marks the largest when the video is wider than the limit', () => {
		expect(widthChoices({ width: 3840, height: 2160 }).at(-1)!.label).toBe('1920 × 1080 (largest)');
	});

	it('defaults to 480 pixels, or the video width when smaller', () => {
		expect(defaultWidth({ width: 1920, height: 1080 })).toBe(480);
		expect(defaultWidth({ width: 320, height: 240 })).toBe(0);
	});
});

describe('frameSchedule', () => {
	it('takes evenly spaced frames from the selection', () => {
		const s = frameSchedule({ start: 2, end: 3 }, 10, 1);
		expect(s.times).toHaveLength(10);
		expect(s.times[0]).toBe(2);
		expect(s.times[9]).toBeCloseTo(2.9);
		expect(s.delays.every((d) => d === 10)).toBe(true);
		expect(s.duration).toBe(1);
	});

	it('rounds delays cumulatively so the timing never drifts', () => {
		const s = frameSchedule({ start: 0, end: 1 }, 30, 1);
		expect(s.delays.slice(0, 6)).toEqual([3, 4, 3, 3, 4, 3]);
		expect(s.delays.reduce((a, b) => a + b, 0)).toBe(100);
		expect(s.duration).toBe(1);
		const odd = frameSchedule({ start: 0, end: 10 }, 12, 1);
		expect(odd.delays.reduce((a, b) => a + b, 0)).toBe(1000);
		expect(Math.min(...odd.delays)).toBe(8);
		expect(Math.max(...odd.delays)).toBe(9);
	});

	it('speeds up and slows down by moving further or less through the video per frame', () => {
		const fast = frameSchedule({ start: 0, end: 4 }, 10, 2);
		expect(fast.times).toHaveLength(20);
		expect(fast.times[1]).toBeCloseTo(0.2);
		expect(fast.duration).toBe(2);
		const slow = frameSchedule({ start: 0, end: 1 }, 10, 0.5);
		expect(slow.times).toHaveLength(20);
		expect(slow.times[1]).toBeCloseTo(0.05);
		expect(slow.duration).toBe(2);
	});

	it('never goes past 50 frames a second, the fastest a GIF plays', () => {
		const s = frameSchedule({ start: 0, end: 1 }, 60, 1);
		expect(s.times).toHaveLength(50);
		expect(s.delays.every((d) => d === 2)).toBe(true);
	});

	it('keeps every frame inside the selection and makes at least one', () => {
		const s = frameSchedule({ start: 1, end: 1.04 }, 10, 1);
		expect(s.times).toEqual([1]);
		expect(s.delays).toEqual([10]);
		const t = frameSchedule({ start: 0.5, end: 7.3 }, 25, 1.5);
		expect(Math.max(...t.times)).toBeLessThan(7.3);
	});

	it('is empty for an empty selection or nonsense rates', () => {
		expect(frameSchedule({ start: 2, end: 2 }, 10, 1).times).toEqual([]);
		expect(frameSchedule({ start: 0, end: 2 }, 0, 1).times).toEqual([]);
		expect(frameSchedule({ start: 0, end: 2 }, 10, Number.NaN).times).toEqual([]);
	});
});

describe('sampleIndices', () => {
	it('spreads samples over the frames', () => {
		expect(sampleIndices(100, 4)).toEqual([12, 37, 62, 87]);
		expect(sampleIndices(3, 8)).toEqual([0, 1, 2]);
		expect(sampleIndices(0, 8)).toEqual([]);
	});
});

describe('measurePairs', () => {
	it('picks neighbouring frames spread over the GIF', () => {
		expect(measurePairs(61)).toEqual([
			[10, 11],
			[30, 31],
			[50, 51],
		]);
		expect(measurePairs(2)).toEqual([[0, 1]]);
		expect(measurePairs(3)).toEqual([
			[0, 1],
			[1, 2],
		]);
		expect(measurePairs(1)).toEqual([]);
	});
});

describe('measuredEstimate', () => {
	it('counts one first frame and the average later one for the rest', () => {
		expect(measuredEstimate({ first: 50_000, next: 20_000 }, 10)).toBe(230_000);
		expect(measuredEstimate({ first: 50_000, next: 0 }, 100)).toBe(50_000);
		expect(measuredEstimate({ first: 50_000, next: 20_000 }, 0)).toBe(0);
	});
});

describe('estimateGifBytes', () => {
	const size = { width: 480, height: 270 };
	const base = { colors: 256, dither: 'ordered' as const, palette: 'global' as const, optimize: true };

	it('grows with frames and pixels', () => {
		const one = estimateGifBytes(size, 10, base);
		expect(estimateGifBytes(size, 20, base)).toBeGreaterThan(one * 1.7);
		expect(estimateGifBytes({ width: 960, height: 540 }, 10, base)).toBeGreaterThan(one * 3.5);
		expect(estimateGifBytes(size, 0, base)).toBe(0);
	});

	it('is smaller with fewer colours, without dithering and when optimised', () => {
		const full = estimateGifBytes(size, 30, base);
		expect(estimateGifBytes(size, 30, { ...base, colors: 32 })).toBeLessThan(full * 0.75);
		expect(estimateGifBytes(size, 30, { ...base, dither: 'none' })).toBeLessThan(full);
		expect(estimateGifBytes(size, 30, { ...base, dither: 'floyd-steinberg' })).toBeGreaterThan(full);
		expect(estimateGifBytes(size, 30, { ...base, optimize: false })).toBeGreaterThan(full * 1.5);
	});

	it('counts a palette per frame', () => {
		const global = estimateGifBytes(size, 30, { ...base, optimize: false });
		const perFrame = estimateGifBytes(size, 30, { ...base, optimize: false, palette: 'per-frame' });
		expect(perFrame - global).toBe(29 * 768);
	});
});

describe('checkOptions', () => {
	const size = { width: 480, height: 270 };

	it('accepts sensible options', () => {
		expect(checkOptions(options(), size, 30, 2_000_000)).toEqual({ error: null, warnings: [] });
	});

	it('refuses too many frames or pixels, with what to change', () => {
		const frames = checkOptions(options(), size, MAX_FRAMES + 1, 1);
		expect(frames.error).toMatch(/1501 frames, and the limit is 1500/);
		expect(frames.error).toMatch(/lower the frame rate/);
		const pixels = checkOptions(options(), { width: 1920, height: 1080 }, 400, 1);
		expect(pixels.error).toMatch(/400 frames of 1920 × 1080/);
	});

	it('refuses bad numbers', () => {
		expect(checkOptions(options({ fps: 0 }), size, 1, 1).error).toMatch(/frame rate/);
		expect(checkOptions(options({ speed: 50 }), size, 1, 1).error).toMatch(/speed/);
		expect(checkOptions(options({ colors: 1 }), size, 1, 1).error).toMatch(/colours/);
		expect(checkOptions(options({ range: { start: 3, end: 3 } }), size, 1, 1).error).toMatch(/Select/);
	});

	it('warns about big files and options that work against each other', () => {
		expect(checkOptions(options(), size, 30, 40_000_000).warnings[0]).toMatch(/large/);
		expect(checkOptions(options({ palette: 'per-frame' }), size, 30, 1).warnings[0]).toMatch(/one palette/);
		expect(checkOptions(options({ dither: 'floyd-steinberg' }), size, 30, 1).warnings[0]).toMatch(
			/saves less/,
		);
	});
});

describe('gifSettings', () => {
	it('turns the options into encoder settings', () => {
		expect(gifSettings(options({ loop: '3' }), { width: 320, height: 180 })).toEqual({
			width: 320,
			height: 180,
			colors: 256,
			dither: 'ordered',
			palette: 'global',
			optimize: true,
			repeat: 2,
		});
		expect(gifSettings(options({ palette: 'per-frame' }), { width: 2, height: 2 }).optimize).toBe(false);
	});
});

describe('outputName', () => {
	it('swaps the extension for .gif', () => {
		expect(outputName('Holiday clip.mp4')).toBe('Holiday clip.gif');
		expect(outputName('noext')).toBe('noext.gif');
	});
});
