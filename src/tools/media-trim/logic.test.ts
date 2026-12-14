import { describe, expect, it } from 'vitest';
import type { MediaInfo } from '~/lib/media-info';
import {
	audioBitrate,
	audioContainerFor,
	describePlan,
	discardMessage,
	outputFormatFor,
	outputName,
	planExport,
	resolutionChoices,
	scaledSize,
	sourceBitrates,
	targetChoices,
	videoBitrate,
	type ExportOptions,
} from './logic';

const CHROME = { video: ['avc', 'vp9', 'vp8', 'av1'], audio: ['aac', 'opus'] };
const CHROMIUM = { video: ['avc', 'vp9', 'vp8', 'av1'], audio: ['opus'] };
const NO_H264 = { video: ['vp9', 'vp8'], audio: ['opus'] };

function mp4(overrides: Partial<MediaInfo> = {}): MediaInfo {
	return {
		container: 'mp4',
		formatName: 'MP4',
		duration: 60,
		size: 60 * 625_000, // 5 Mbps in all
		video: { codec: 'avc', width: 1920, height: 1080, frameRate: 30, bitrate: 4_800_000, decodable: true },
		audio: { codec: 'aac', sampleRate: 48000, channels: 2, bitrate: 128_000, decodable: true },
		tracks: [
			{ type: 'video', codec: 'avc', language: 'und' },
			{ type: 'audio', codec: 'aac', language: 'und' },
		],
		...overrides,
	};
}

function mp3(): MediaInfo {
	return {
		container: 'mp3',
		formatName: 'MP3',
		duration: 200,
		size: 200 * 24_000, // 192 kbps
		video: null,
		audio: { codec: 'mp3', sampleRate: 44100, channels: 2, bitrate: null, decodable: true },
		tracks: [{ type: 'audio', codec: 'mp3', language: 'und' }],
	};
}

const options = (overrides: Partial<ExportOptions> = {}): ExportOptions => ({
	target: 'same',
	range: { start: 10, end: 20 },
	resolution: 0,
	quality: 'keep',
	keepAudio: true,
	exactCut: false,
	...overrides,
});

describe('planExport: copying without re-encoding', () => {
	it('copies both tracks when trimming in the same format', () => {
		const plan = planExport(mp4(), options(), CHROME, 10);
		expect(plan.format).toBe('mp4');
		expect(plan.video).toEqual({ action: 'copy', codec: 'avc' });
		expect(plan.audio).toEqual({ action: 'copy', codec: 'aac' });
		expect(plan.start).toBe(10);
		expect(plan.snappedBy).toBe(0);
		expect(plan.notes[0]).toMatch(/Nothing is re-encoded/);
	});

	it('moves the start back to the keyframe and says so', () => {
		const plan = planExport(mp4(), options({ range: { start: 12.5, end: 20 } }), CHROME, 10);
		expect(plan.start).toBe(10);
		expect(plan.snappedBy).toBe(2.5);
		expect(plan.notes.join(' ')).toContain('the copy starts at 0:10.00: 2.5 s before your start');
		expect(plan.notes.join(' ')).toContain('"Exact cut"');
	});

	it('re-encodes the video for an exact cut, keeping the start', () => {
		const plan = planExport(mp4(), options({ range: { start: 12.5, end: 20 }, exactCut: true }), CHROME, 10);
		expect(plan.start).toBe(12.5);
		expect(plan.video).toMatchObject({ action: 'encode', codec: 'avc', width: 1920, height: 1080 });
		expect(plan.audio).toEqual({ action: 'copy', codec: 'aac' });
	});

	it('starts at a keyframe less than a frame after the start', () => {
		const plan = planExport(mp4(), options({ range: { start: 2, end: 6 } }), CHROME, 2.021);
		expect(plan.start).toBe(2.021);
		expect(plan.snappedBy).toBe(0);
		expect(plan.notes.join(' ')).not.toContain('keyframe');
	});

	it('copies an exact cut that already starts on a keyframe', () => {
		const plan = planExport(mp4(), options({ exactCut: true }), CHROME, 10);
		expect(plan.video?.action).toBe('copy');
	});

	it('copies VP9 into WebM and extracts audio as it is', () => {
		const webm = mp4({
			container: 'webm',
			formatName: 'WebM',
			video: { codec: 'vp9', width: 1280, height: 720, frameRate: 25, bitrate: null, decodable: true },
			audio: { codec: 'opus', sampleRate: 48000, channels: 2, bitrate: null, decodable: true },
		});
		expect(planExport(webm, options({ target: 'webm' }), CHROME, 10).video?.action).toBe('copy');
		const audio = planExport(webm, options({ target: 'audio' }), CHROME, 10);
		expect(audio.format).toBe('ogg');
		expect(audio.video).toBeNull();
		expect(audio.audio).toEqual({ action: 'copy', codec: 'opus' });
		// No video, so no keyframe snapping either.
		expect(audio.start).toBe(10);
	});

	it('trims MP3 without an MP3 encoder', () => {
		const plan = planExport(mp3(), options({ range: { start: 30, end: 90 } }), CHROMIUM, null);
		expect(plan.format).toBe('mp3');
		expect(plan.audio).toEqual({ action: 'copy', codec: 'mp3' });
		// 60 s at the file's 192 kbps.
		expect(plan.estimatedBytes).toBeGreaterThan(1_430_000);
		expect(plan.estimatedBytes).toBeLessThan(1_470_000);
	});
});

describe('planExport: converting', () => {
	it('converts to WebM with VP9 and Opus', () => {
		const plan = planExport(mp4(), options({ target: 'webm' }), CHROME, 10);
		expect(plan.format).toBe('webm');
		expect(plan.video).toMatchObject({ action: 'encode', codec: 'vp9' });
		expect(plan.audio).toMatchObject({ action: 'encode', codec: 'opus', bitrate: 128_000 });
	});

	it('scales down and lowers the bitrate', () => {
		const plan = planExport(
			mp4(),
			options({ target: 'mp4', resolution: 720, quality: 'medium' }),
			CHROME,
			10,
		);
		expect(plan.video).toMatchObject({ action: 'encode', codec: 'avc', width: 1280, height: 720 });
		const bitrate = (plan.video as { bitrate: number }).bitrate;
		expect(bitrate).toBe(1_659_000); // 1280 × 720 × 30 fps × 0.06 bits per pixel
		expect(plan.audio).toEqual({ action: 'copy', codec: 'aac' });
		// The bits, plus 1% and 1 KB for the container.
		expect(plan.estimatedBytes).toBe(Math.round((((1_659_000 + 128_000) * 10) / 8) * 1.01 + 1024));
	});

	it('falls back to Opus in MP4 when AAC cannot be encoded, and says so', () => {
		const webm = mp4({
			audio: { codec: 'opus', sampleRate: 48000, channels: 2, bitrate: null, decodable: true },
		});
		const plan = planExport(webm, options({ target: 'mp4' }), CHROMIUM, 10);
		expect(plan.audio).toEqual({ action: 'copy', codec: 'opus' });
		expect(plan.notes.join(' ')).toContain("can't encode AAC audio, so the MP4's audio is Opus");
		// With an AAC encoder, the Opus is converted for the widest support.
		expect(planExport(webm, options({ target: 'mp4' }), CHROME, 10).audio).toMatchObject({
			action: 'encode',
			codec: 'aac',
		});
		// Vorbis can't go in an MP4, so it becomes Opus.
		const vorbis = mp4({
			audio: { codec: 'vorbis', sampleRate: 48000, channels: 2, bitrate: null, decodable: true },
		});
		expect(planExport(vorbis, options({ target: 'mp4' }), CHROMIUM, 10).audio).toMatchObject({
			action: 'encode',
			codec: 'opus',
		});
	});

	it('explains when H.264 cannot be encoded', () => {
		const webm = mp4({
			video: { codec: 'vp9', width: 640, height: 360, frameRate: 30, bitrate: null, decodable: true },
		});
		expect(() => planExport(webm, options({ target: 'mp4' }), NO_H264, 10)).toThrow(
			"This browser can't encode H.264 video. Choose WebM instead.",
		);
		expect(() => planExport(mp4(), options({ target: 'mp4', resolution: 480 }), NO_H264, 10)).toThrow(
			'keep the original size and quality to copy the video',
		);
	});

	it('explains when the video cannot be decoded', () => {
		const hevc = mp4({
			video: { codec: 'hevc', width: 3840, height: 2160, frameRate: 30, bitrate: null, decodable: false },
		});
		expect(() => planExport(hevc, options({ target: 'webm' }), CHROME, 0)).toThrow(
			"can't decode H.265 (HEVC) video, so it can only copy it",
		);
		expect(planExport(hevc, options(), CHROME, 10).video).toEqual({ action: 'copy', codec: 'hevc' });
	});

	it('removes audio on request', () => {
		const plan = planExport(mp4(), options({ keepAudio: false }), CHROME, 10);
		expect(plan.audio).toBeNull();
		expect(plan.notes).toContain('The audio is removed.');
	});

	it('writes WAV as 16-bit PCM and sizes it exactly', () => {
		const plan = planExport(mp3(), options({ target: 'wav', range: { start: 0, end: 10 } }), CHROMIUM, null);
		expect(plan.audio).toEqual({ action: 'encode', codec: 'pcm-s16', bitrate: 44100 * 2 * 16 });
		expect(plan.estimatedBytes).toBe(Math.round(((44100 * 2 * 16 * 10) / 8) * 1.01 + 1024));
	});

	it('refuses M4A without an AAC encoder', () => {
		expect(() => planExport(mp3(), options({ target: 'm4a' }), CHROMIUM, null)).toThrow(
			"can't encode AAC audio. Choose Ogg (Opus) or WAV",
		);
	});

	it('mentions tracks it leaves out', () => {
		const info = mp4();
		info.tracks.push({ type: 'subtitle', codec: 'webvtt', language: 'eng' });
		info.tracks.push({ type: 'audio', codec: 'aac', language: 'fra' });
		expect(planExport(info, options(), CHROME, 10).notes.join(' ')).toContain('this file has 2 other tracks');
	});

	it('refuses an export with nothing in it', () => {
		const silent = mp4({ video: null, audio: null, tracks: [] });
		expect(() => planExport(silent, options({ target: 'mp4' }), CHROME, null)).toThrow('no video');
	});
});

describe('targets and containers', () => {
	it('offers video formats for video and audio formats for audio', () => {
		expect(targetChoices(mp4()).map((t) => t.id)).toEqual([
			'same',
			'mp4',
			'webm',
			'audio',
			'm4a',
			'ogg',
			'wav',
		]);
		expect(targetChoices(mp3()).map((t) => t.id)).toEqual(['same', 'm4a', 'ogg', 'wav']);
		expect(targetChoices(mp4())[0]!.label).toBe('Same format (MP4)');
		expect(targetChoices(mp4())[3]!.label).toBe('Audio only, as it is (AAC)');
	});

	it("disables writing formats the tool can't write", () => {
		const hls = { ...mp3(), container: null, formatName: 'HTTP Live Streaming (HLS)' };
		expect(targetChoices(hls)[0]!.disabled).toContain('but not write them');
		expect(() => planExport(hls, options(), CHROME, null)).toThrow(
			'read HTTP Live Streaming (HLS) files but not write',
		);
	});

	it('puts extracted audio in the container made for its codec', () => {
		expect(audioContainerFor('aac')).toBe('m4a');
		expect(audioContainerFor('mp3')).toBe('mp3');
		expect(audioContainerFor('vorbis')).toBe('ogg');
		expect(audioContainerFor('pcm-s24')).toBe('wav');
		expect(audioContainerFor('pcm-s16be')).toBe('mka');
		expect(audioContainerFor('ac3')).toBe('mka');
		expect(outputFormatFor('same', mp4({ video: null }))).toBe('m4a');
	});
});

describe('sizes and bitrates', () => {
	it('scales down to even sizes, never up', () => {
		expect(scaledSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
		expect(scaledSize(1080, 1920, 480)).toEqual({ width: 480, height: 854 });
		expect(scaledSize(1280, 720, 1080)).toEqual({ width: 1280, height: 720 });
		expect(scaledSize(1280, 720, 0)).toEqual({ width: 1280, height: 720 });
		expect(scaledSize(853, 480, 360)).toEqual({ width: 640, height: 360 });
	});

	it('offers only smaller standard sizes', () => {
		expect(resolutionChoices({ width: 1280, height: 720 }).map((c) => c.label)).toEqual([
			'Original (1280 × 720)',
			'480p (854 × 480)',
			'360p (640 × 360)',
			'240p (426 × 240)',
		]);
	});

	it('picks bitrates by size, quality and codec, without exceeding the original', () => {
		expect(videoBitrate(1920, 1080, 30, 'high', 'avc')).toBe(6_221_000);
		expect(videoBitrate(1920, 1080, 30, 'high', 'vp9')).toBe(4_355_000);
		// The original only needs 2 Mbps of H.264: VP9 needs 70% of that.
		const source = { bitrate: 2_000_000, codec: 'avc', width: 1920, height: 1080 };
		expect(videoBitrate(1920, 1080, 30, 'high', 'vp9', source)).toBe(1_400_000);
		expect(videoBitrate(1920, 1080, 30, 'keep', 'avc', source)).toBe(2_000_000);
		expect(videoBitrate(160, 90, 30, 'low', 'avc')).toBe(100_000);
	});

	it('picks audio bitrates, with PCM at its exact rate', () => {
		const stereo = { sampleRate: 48000, channels: 2, bitrate: null };
		expect(audioBitrate('aac', 'medium', stereo)).toBe(128_000);
		expect(audioBitrate('opus', 'low', { ...stereo, channels: 1 })).toBe(38_400);
		expect(audioBitrate('opus', 'keep', { ...stereo, bitrate: 320_000 })).toBe(160_000);
		expect(audioBitrate('pcm-s16', 'keep', stereo)).toBe(1_536_000);
	});

	it('estimates track bitrates from metadata or file size', () => {
		expect(sourceBitrates(mp4())).toEqual({ video: 4_800_000, audio: 128_000 });
		expect(sourceBitrates(mp3())).toEqual({ video: 0, audio: 192_000 });
		const bare = mp4({
			video: { codec: 'avc', width: 1920, height: 1080, frameRate: 30, bitrate: null, decodable: true },
			audio: { codec: 'aac', sampleRate: 48000, channels: 2, bitrate: null, decodable: true },
		});
		expect(sourceBitrates(bare)).toEqual({ video: 4_840_000, audio: 160_000 });
	});
});

describe('describing and naming', () => {
	it('describes each track', () => {
		const plan = planExport(mp4(), options({ target: 'webm', resolution: 720 }), CHROME, 10);
		expect(describePlan(plan)).toEqual([
			// The original's 4.8 Mbps of H.264, for 44% of the pixels, in VP9.
			'Video: re-encoded to VP9 at 1280 × 720, about 1493 kbps',
			'Audio: re-encoded to Opus, about 128 kbps',
		]);
		expect(describePlan(planExport(mp4(), options(), CHROME, 10))).toEqual([
			'Video: H.264, copied as it is',
			'Audio: AAC, copied as it is',
		]);
	});

	it('names the output', () => {
		const plan = planExport(mp4(), options({ target: 'webm' }), CHROME, 10);
		expect(outputName('Holiday.MOV', plan, true)).toBe('Holiday-trimmed.webm');
		expect(outputName('Holiday.mov', plan, false)).toBe('Holiday-converted.webm');
	});

	it('explains discarded tracks', () => {
		expect(discardMessage('audio', 'undecodable_source_codec', 'eac3')).toBe(
			"The Dolby Digital Plus (E-AC-3) audio can't be decoded by this browser.",
		);
		expect(discardMessage('video', 'cannot_copy', 'hevc')).toContain("can't be copied");
	});
});
