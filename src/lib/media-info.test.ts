import { describe, expect, it } from 'vitest';
import { accepts } from './accepts';
import {
	accumulatePeaks,
	AUDIO_ACCEPTS,
	channelLabel,
	codecLabel,
	containerFromFormatName,
	describeAudio,
	describeVideo,
	formatBitrate,
	formatFrameRate,
	isPcm,
	VIDEO_ACCEPTS,
} from './media-info';

describe('codecLabel', () => {
	it('names common codecs the way people know them', () => {
		expect(codecLabel('avc')).toBe('H.264');
		expect(codecLabel('hevc')).toBe('H.265 (HEVC)');
		expect(codecLabel('opus')).toBe('Opus');
		expect(codecLabel('eac3')).toBe('Dolby Digital Plus (E-AC-3)');
		expect(codecLabel(null)).toBe('Unknown codec');
		expect(codecLabel('xyz')).toBe('XYZ');
	});

	it('spells out PCM sample formats', () => {
		expect(codecLabel('pcm-s16')).toBe('PCM 16-bit');
		expect(codecLabel('pcm-f32be')).toBe('PCM 32-bit float big-endian');
		expect(codecLabel('pcm-u8')).toBe('PCM 8-bit unsigned');
		expect(isPcm('pcm-s24')).toBe(true);
		expect(isPcm('ulaw')).toBe(true);
		expect(isPcm('aac')).toBe(false);
		expect(isPcm(null)).toBe(false);
	});
});

describe('containers', () => {
	it('maps reader format names to the containers the tools write', () => {
		expect(containerFromFormatName('QuickTime File Format')).toBe('mov');
		expect(containerFromFormatName('WAVE')).toBe('wav');
		expect(containerFromFormatName('Matroska')).toBe('mkv');
		expect(containerFromFormatName('HTTP Live Streaming (HLS)')).toBeNull();
	});
});

describe('descriptions', () => {
	it('formats bitrates, frame rates and channels', () => {
		expect(formatBitrate(128_000)).toBe('128 kbps');
		expect(formatBitrate(4_210_000)).toBe('4.2 Mbps');
		expect(formatBitrate(25_000_000)).toBe('25 Mbps');
		expect(formatBitrate(0)).toBe('—');
		expect(formatFrameRate(30)).toBe('30 fps');
		expect(formatFrameRate(30000 / 1001)).toBe('29.97 fps');
		expect(channelLabel(1)).toBe('Mono');
		expect(channelLabel(6)).toBe('5.1 surround');
		expect(channelLabel(3)).toBe('3 channels');
	});

	it('describes tracks in one line, leaving out what is unknown', () => {
		expect(
			describeVideo({
				codec: 'avc',
				width: 1920,
				height: 1080,
				frameRate: 30,
				bitrate: 4_200_000,
				decodable: true,
			}),
		).toBe('H.264 · 1920 × 1080 · 30 fps · 4.2 Mbps');
		expect(
			describeVideo({
				codec: 'vp9',
				width: 640,
				height: 360,
				frameRate: null,
				bitrate: null,
				decodable: true,
			}),
		).toBe('VP9 · 640 × 360');
		expect(
			describeAudio({ codec: 'aac', sampleRate: 44100, channels: 2, bitrate: 128_000, decodable: true }),
		).toBe('AAC · 44.1 kHz · Stereo · 128 kbps');
	});
});

describe('accept lists', () => {
	it('match media files, including ones browsers give no type', () => {
		const file = (name: string, type = '') => ({ name, type });
		expect(accepts(VIDEO_ACCEPTS, file('clip.mp4', 'video/mp4'))).toBe(true);
		expect(accepts(VIDEO_ACCEPTS, file('film.mkv'))).toBe(true);
		expect(accepts(VIDEO_ACCEPTS, file('song.mp3', 'audio/mpeg'))).toBe(false);
		expect(accepts(AUDIO_ACCEPTS, file('voice.opus'))).toBe(true);
		expect(accepts(AUDIO_ACCEPTS, file('song.flac', 'audio/flac'))).toBe(true);
	});
});

describe('accumulatePeaks', () => {
	it('keeps the loudest sample of each column, from any channel', () => {
		// 4 seconds at 4 samples per second, in 4 columns.
		const peaks = new Float32Array(4);
		const left = new Float32Array([0.1, -0.2, 0.1, 0, 0.5, 0.5, -0.9, 0.1]);
		const right = new Float32Array([0, 0.3, 0, 0, 0, 0, 0, 0]);
		accumulatePeaks(peaks, [left, right], 0, 4, 4);
		expect([...peaks].map((p) => Math.round(p * 10) / 10)).toEqual([0.3, 0.9, 0, 0]);
		// A later buffer lands in later columns.
		accumulatePeaks(peaks, [new Float32Array([0.25, 0.75, 0, 0])], 3, 4, 4);
		expect(peaks[3]).toBeCloseTo(0.75);
	});

	it('ignores samples outside the media and empty input', () => {
		const peaks = new Float32Array(2);
		accumulatePeaks(peaks, [new Float32Array([1, 1])], 10, 1, 2);
		accumulatePeaks(peaks, [new Float32Array([1])], 0, 0, 2);
		expect([...peaks]).toEqual([0, 0]);
	});
});
