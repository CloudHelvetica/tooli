import { describe, expect, it } from 'vitest';
import type { MediaInfo } from '~/lib/media-info';
import { compressedName, MB, planCompression, targetBytes } from './logic';

const caps = { video: ['avc', 'vp9'], audio: ['aac', 'opus'] };
const info = (over: Partial<MediaInfo> = {}): MediaInfo => ({
	container: 'mp4',
	formatName: 'MP4',
	duration: 60,
	size: 120 * MB,
	video: { codec: 'avc', width: 1920, height: 1080, frameRate: 30, bitrate: 15_000_000, decodable: true },
	audio: { codec: 'aac', sampleRate: 48000, channels: 2, bitrate: 192_000, decodable: true },
	tracks: [],
	...over,
});

describe('video-compress', () => {
	it('fits the budget', () => {
		const plan = planCompression(info(), { targetBytes: 25 * MB, keepAudio: true, maxShortSide: 0 }, caps);
		expect(plan.format).toBe('mp4');
		expect(plan.video?.action).toBe('encode');
		expect(plan.estimatedBytes).toBeLessThan(25 * MB);
		expect(plan.estimatedBytes).toBeGreaterThan(20 * MB);
		expect(plan.audio).toMatchObject({ codec: 'aac', bitrate: 128_000 });
	});
	it('scales down for tight budgets', () => {
		const plan = planCompression(info(), { targetBytes: 8 * MB, keepAudio: true, maxShortSide: 0 }, caps);
		const v = plan.video as { width: number; height: number };
		expect(v.height).toBeLessThan(1080);
		expect(plan.notes.join(' ')).toMatch(/Scaled down/);
	});
	it('respects a maximum size', () => {
		const plan = planCompression(
			info(),
			{ targetBytes: 100 * MB, keepAudio: false, maxShortSide: 720 },
			caps,
		);
		expect(plan.video).toMatchObject({ width: 1280, height: 720 });
		expect(plan.audio).toBeNull();
	});
	it('falls back to WebM without H.264', () => {
		const plan = planCompression(
			info(),
			{ targetBytes: 25 * MB, keepAudio: true, maxShortSide: 0 },
			{
				video: ['vp9'],
				audio: ['opus'],
			},
		);
		expect(plan.format).toBe('webm');
		expect(plan.video?.codec).toBe('vp9');
		expect(plan.audio?.codec).toBe('opus');
	});
	it('refuses impossible targets', () => {
		expect(() =>
			planCompression(
				info({ duration: 3600 }),
				{ targetBytes: 5 * MB, keepAudio: true, maxShortSide: 0 },
				caps,
			),
		).toThrow(/too small/);
		expect(() =>
			planCompression(info({ video: null }), { targetBytes: MB, keepAudio: true, maxShortSide: 0 }, caps),
		).toThrow(/no video/);
		expect(() =>
			planCompression(
				info(),
				{ targetBytes: 25 * MB, keepAudio: true, maxShortSide: 0 },
				{ video: [], audio: [] },
			),
		).toThrow(/can't encode/);
	});
	it('works out target sizes and names', () => {
		expect(targetBytes('25', 0, 0)).toBe(25 * MB);
		expect(targetBytes('half', 80 * MB, 0)).toBe(40 * MB);
		expect(targetBytes('custom', 0, 12.5)).toBe(12.5 * MB);
		expect(() => targetBytes('custom', 0, 0)).toThrow();
		expect(compressedName('holiday.MOV', 'mp4')).toBe('holiday-compressed.mp4');
	});
});
