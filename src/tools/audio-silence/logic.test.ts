import { describe, expect, it } from 'vitest';
import { autoThreshold, encodeWav, keepRanges, levels, splice, totalLength } from './logic';

const RATE = 1000;
/** Tone where `on` is true, silence elsewhere: one value per 10 ms. */
function signal(pattern: string): Float32Array {
	const out = new Float32Array(pattern.length * 10);
	for (let i = 0; i < out.length; i++)
		out[i] = pattern[Math.floor(i / 10)] === '#' ? Math.sin(i) * 0.5 : 0.0001 * Math.sin(i);
	return out;
}

describe('audio-silence', () => {
	const pattern = '.....' + '##########' + '....................' + '##########' + '.....';
	const data = signal(pattern);
	const duration = data.length / RATE;
	const dbs = levels([data], RATE, 0.01);

	it('measures levels', () => {
		expect(dbs.length).toBe(pattern.length);
		expect(dbs[0]!).toBeLessThan(-70);
		expect(dbs[6]!).toBeGreaterThan(-15);
		expect(autoThreshold(dbs)).toBeLessThan(-40);
	});
	it('trims only the edges', () => {
		const keep = keepRanges(dbs, 0.01, duration, {
			thresholdDb: -40,
			minSilence: 0.1,
			mode: 'edges',
			keepPause: 0,
		});
		expect(keep).toHaveLength(1);
		expect(keep[0]!.start).toBeCloseTo(0.05, 5);
		expect(keep[0]!.end).toBeCloseTo(0.45, 5);
	});
	it('shortens pauses', () => {
		const keep = keepRanges(dbs, 0.01, duration, {
			thresholdDb: -40,
			minSilence: 0.1,
			mode: 'all',
			keepPause: 0.04,
		});
		expect(keep).toHaveLength(2);
		// 2 × 0.1 s of sound, 0.04 s of the pause, and 0.02 s of lead-in and tail.
		expect(totalLength(keep)).toBeCloseTo(0.28, 5);
		// A pause shorter than the minimum stays.
		const none = keepRanges(dbs, 0.01, duration, {
			thresholdDb: -40,
			minSilence: 0.5,
			mode: 'all',
			keepPause: 0,
		});
		expect(none).toHaveLength(1);
	});
	it('handles all-silent audio', () => {
		const quiet = levels([signal('.....')], RATE);
		expect(
			keepRanges(quiet, 0.01, 0.05, { thresholdDb: -40, minSilence: 0.1, mode: 'all', keepPause: 0 }),
		).toEqual([]);
	});
	it('splices and encodes', () => {
		const out = splice([data, data], RATE, [
			{ start: 0.05, end: 0.15 },
			{ start: 0.35, end: 0.45 },
		]);
		expect(out).toHaveLength(2);
		expect(out[0]!.length).toBe(200);
		const wav = encodeWav(out, RATE);
		expect(wav.length).toBe(44 + 200 * 2 * 2);
		expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
		expect(new DataView(wav.buffer).getUint16(22, true)).toBe(2);
	});
});
