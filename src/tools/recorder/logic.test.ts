import { describe, expect, it } from 'vitest';
import {
	audioPlan,
	bubbleRect,
	bytesPerMinute,
	chooseFormat,
	describeError,
	deviceChoices,
	fileName,
	fitWithin,
	formatClock,
	level,
	meterFraction,
	modeUnavailable,
	smoothLevel,
	squareCrop,
	Stopwatch,
	videoBitrate,
} from './logic';

/** What Chromium without proprietary codecs reports to MediaRecorder.isTypeSupported. */
const chromium = new Set([
	'video/webm;codecs=vp9,opus',
	'video/webm;codecs=vp8,opus',
	'video/webm',
	'video/mp4;codecs=avc1,opus',
	'video/mp4',
	'audio/webm;codecs=opus',
	'audio/webm',
	'audio/mp4;codecs=opus',
	'audio/mp4',
]);
/** Safari: MP4 with AAC only. */
const safari = new Set([
	'video/mp4;codecs=avc1,mp4a.40.2',
	'video/mp4',
	'audio/mp4;codecs=mp4a.40.2',
	'audio/mp4',
]);
/** Firefox: WebM only. */
const firefox = new Set([
	'video/webm;codecs=vp9,opus',
	'video/webm;codecs=vp8,opus',
	'video/webm',
	'audio/webm;codecs=opus',
	'audio/webm',
]);
const supports = (set: Set<string>) => (type: string) => set.has(type);

describe('chooseFormat', () => {
	it('picks WebM in Chromium and Firefox, where MP4 has no AAC', () => {
		expect(chooseFormat('auto', true, supports(chromium))).toMatchObject({
			mimeType: 'video/webm;codecs=vp9,opus',
			extension: 'webm',
			label: 'WebM (VP9 video, Opus sound)',
			note: null,
		});
		expect(chooseFormat('auto', true, supports(firefox))?.extension).toBe('webm');
	});

	it('picks MP4 with AAC where the browser has it', () => {
		expect(chooseFormat('auto', true, supports(safari))).toMatchObject({
			mimeType: 'video/mp4;codecs=avc1,mp4a.40.2',
			extension: 'mp4',
		});
		expect(chooseFormat('auto', false, supports(safari))).toMatchObject({
			extension: 'm4a',
			label: 'M4A (AAC)',
		});
	});

	it('honours an explicit choice when the browser can do it', () => {
		expect(chooseFormat('mp4', true, supports(chromium))).toMatchObject({
			mimeType: 'video/mp4;codecs=avc1,opus',
			label: 'MP4 (H.264 video, Opus sound)',
			note: null,
		});
		expect(chooseFormat('webm', false, supports(chromium))?.mimeType).toBe('audio/webm;codecs=opus');
	});

	it('falls back, saying so, when the chosen format is not available', () => {
		const mp4 = chooseFormat('mp4', true, supports(firefox))!;
		expect(mp4.extension).toBe('webm');
		expect(mp4.note).toMatch(/can't record MP4/);
		const webm = chooseFormat('webm', true, supports(safari))!;
		expect(webm.extension).toBe('mp4');
		expect(webm.note).toMatch(/can't record WebM/);
	});

	it('returns null when nothing can be recorded', () => {
		expect(chooseFormat('auto', true, () => false)).toBeNull();
	});
});

describe('modeUnavailable', () => {
	const all = { display: true, userMedia: true, recorder: true };

	it('allows every mode where everything is supported', () => {
		for (const mode of ['screen', 'screen-camera', 'camera', 'microphone'] as const) {
			expect(modeUnavailable(mode, all)).toBeNull();
		}
	});

	it('explains what is missing', () => {
		const phone = { ...all, display: false };
		expect(modeUnavailable('screen', phone)).toMatch(/can't record the screen/);
		expect(modeUnavailable('camera', phone)).toBeNull();
		expect(modeUnavailable('microphone', { ...all, userMedia: false })).toMatch(/HTTPS/);
		expect(modeUnavailable('camera', { ...all, recorder: false })).toMatch(/can't record media/);
	});
});

describe('videoBitrate', () => {
	it('scales with pixels and frame rate, within limits', () => {
		expect(videoBitrate('standard', 1920, 1080, 30)).toBe(4_976_640);
		expect(videoBitrate('high', 1920, 1080, 30)).toBe(9_953_280);
		expect(videoBitrate('standard', 320, 240, 30)).toBe(500_000);
		expect(videoBitrate('high', 3840, 2160, 60)).toBe(25_000_000);
	});

	it('gives megabytes a minute', () => {
		expect(bytesPerMinute(8_000_000)).toBe(60_000_000);
	});
});

describe('bubbleRect', () => {
	it('puts a square bubble in the chosen corner with a margin', () => {
		expect(bubbleRect(1920, 1080, 'bottom-right', 'medium')).toEqual({
			x: 1580,
			y: 740,
			width: 302,
			height: 302,
		});
		expect(bubbleRect(1920, 1080, 'top-left', 'medium')).toEqual({ x: 38, y: 38, width: 302, height: 302 });
		expect(bubbleRect(1920, 1080, 'top-right', 'small')).toMatchObject({ x: 1666, y: 38, width: 216 });
		expect(bubbleRect(1920, 1080, 'bottom-left', 'large')).toMatchObject({ x: 38, y: 632, width: 410 });
	});

	it('sizes from the shorter side, so portrait screens work too', () => {
		const r = bubbleRect(1080, 1920, 'bottom-right', 'medium');
		expect(r.width).toBe(302);
		expect(r.x + r.width).toBeLessThan(1080);
		expect(r.y + r.height).toBeLessThan(1920);
	});
});

describe('squareCrop', () => {
	it('takes the centred square', () => {
		expect(squareCrop(1280, 720)).toEqual({ x: 280, y: 0, width: 720, height: 720 });
		expect(squareCrop(480, 640)).toEqual({ x: 0, y: 80, width: 480, height: 480 });
	});
});

describe('fitWithin', () => {
	it('scales down to fit, keeping the shape and even sides', () => {
		expect(fitWithin(3840, 2160, 1920, 1080)).toEqual({ width: 1920, height: 1080 });
		expect(fitWithin(2560, 1600, 1920, 1080)).toEqual({ width: 1728, height: 1080 });
		expect(fitWithin(1279, 719, 1920, 1080)).toEqual({ width: 1280, height: 720 });
	});
});

describe('Stopwatch', () => {
	it('counts recorded time and leaves out pauses', () => {
		const watch = new Stopwatch();
		watch.start(1000);
		expect(watch.elapsed(3500)).toBe(2500);
		watch.pause(4000);
		expect(watch.running).toBe(false);
		expect(watch.elapsed(9000)).toBe(3000);
		watch.resume(10_000);
		expect(watch.elapsed(12_000)).toBe(5000);
		// Pausing twice or resuming twice changes nothing.
		watch.pause(13_000);
		watch.pause(20_000);
		watch.resume(21_000);
		watch.resume(30_000);
		expect(watch.elapsed(31_000)).toBe(16_000);
	});

	it('starts again from zero', () => {
		const watch = new Stopwatch();
		watch.start(0);
		watch.start(5000);
		expect(watch.elapsed(6000)).toBe(1000);
	});
});

describe('formatClock', () => {
	it('shows minutes and seconds, then hours', () => {
		expect(formatClock(0)).toBe('0:00');
		expect(formatClock(7999)).toBe('0:07');
		expect(formatClock(754_000)).toBe('12:34');
		expect(formatClock(3_723_000)).toBe('1:02:03');
		expect(formatClock(-5)).toBe('0:00');
	});
});

describe('level', () => {
	it('measures peak and RMS in dBFS', () => {
		const full = new Float32Array(480).map((_, i) => Math.sin((2 * Math.PI * i) / 48));
		const { peak, rms } = level(full);
		expect(peak).toBeCloseTo(0, 1);
		expect(rms).toBeCloseTo(-3.01, 1);
		const quiet = full.map((v) => v * 0.01);
		expect(level(quiet).peak).toBeCloseTo(-40, 1);
	});

	it('reads silence as the floor', () => {
		expect(level(new Float32Array(128))).toEqual({ peak: -100, rms: -100 });
		expect(level(new Float32Array(0))).toEqual({ peak: -100, rms: -100 });
	});

	it('maps to a meter over 60 dB', () => {
		expect(meterFraction(0)).toBe(1);
		expect(meterFraction(-30)).toBe(0.5);
		expect(meterFraction(-100)).toBe(0);
		expect(meterFraction(6)).toBe(1);
	});

	it('rises at once and falls slowly', () => {
		expect(smoothLevel(-40, -10, 16)).toBe(-10);
		expect(smoothLevel(-10, -60, 100)).toBe(-13);
		expect(smoothLevel(-10, -12, 1000)).toBe(-12);
	});
});

describe('deviceChoices', () => {
	it('lists devices of one kind, naming unlabelled ones', () => {
		const devices = [
			{ deviceId: 'a', label: '', kind: 'videoinput' },
			{ deviceId: 'b', label: 'USB mic', kind: 'audioinput' },
			{ deviceId: 'c', label: '', kind: 'videoinput' },
			{ deviceId: 'communications', label: 'Comms', kind: 'audioinput' },
			{ deviceId: 'd', label: 'Speakers', kind: 'audiooutput' },
		];
		expect(deviceChoices(devices, 'videoinput')).toEqual([
			{ value: 'a', label: 'Camera 1' },
			{ value: 'c', label: 'Camera 2' },
		]);
		expect(deviceChoices(devices, 'audioinput')).toEqual([{ value: 'b', label: 'USB mic' }]);
	});
});

describe('describeError', () => {
	it('explains common failures', () => {
		expect(describeError('NotAllowedError', 'screen')).toMatch(/cancelled or blocked/);
		expect(describeError('NotAllowedError', 'camera')).toMatch(/wasn't allowed to use the camera/);
		expect(describeError('NotFoundError', 'microphone')).toMatch(/No microphone was found/);
		expect(describeError('NotReadableError', 'camera')).toMatch(/Another app/);
		expect(describeError('Weird', 'camera')).toMatch(/\(Weird\)/);
	});
});

describe('fileName', () => {
	it('stamps the local date and time', () => {
		expect(fileName(new Date(2026, 2, 1, 14, 5, 9), 'webm')).toBe('recording-2026-03-01-14-05-09.webm');
	});
});

describe('audioPlan', () => {
	it('mixes the microphone and the shared sound for screen recordings', () => {
		expect(audioPlan('screen', { microphone: true, systemAudio: true }, true)).toEqual({
			microphone: true,
			system: true,
		});
		// Nothing to mix when the shared screen has no sound (e.g. a window on most systems).
		expect(audioPlan('screen-camera', { microphone: false, systemAudio: true }, false)).toEqual({
			microphone: false,
			system: false,
		});
	});

	it('always records the microphone in microphone mode, and never shared sound without a screen', () => {
		expect(audioPlan('microphone', { microphone: false, systemAudio: true }, false)).toEqual({
			microphone: true,
			system: false,
		});
		expect(audioPlan('camera', { microphone: false, systemAudio: true }, false)).toEqual({
			microphone: false,
			system: false,
		});
	});
});
