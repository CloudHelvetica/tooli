/**
 * Plan a compression to a target file size: pick a container and codecs this browser can encode,
 * split the size budget between audio and video, and pick the largest resolution that budget can
 * still make look decent.
 */
import type { MediaInfo } from '~/lib/media-info';
import { RESOLUTIONS, scaledSize, type Capabilities, type ExportPlan } from '../media-trim/logic';

export const MB = 1_000_000;

export const PRESETS: { id: string; label: string; bytes?: number; fraction?: number }[] = [
	{ id: '8', label: '8 MB', bytes: 8 * MB },
	{ id: '10', label: '10 MB (Discord)', bytes: 10 * MB },
	{ id: '16', label: '16 MB', bytes: 16 * MB },
	{ id: '25', label: '25 MB (Gmail, Outlook)', bytes: 25 * MB },
	{ id: '50', label: '50 MB', bytes: 50 * MB },
	{ id: '100', label: '100 MB (WhatsApp)', bytes: 100 * MB },
	{ id: 'half', label: 'Half the size', fraction: 0.5 },
	{ id: 'quarter', label: 'A quarter of the size', fraction: 0.25 },
	{ id: 'custom', label: 'Custom…' },
];

export interface CompressOptions {
	/** The size to stay under, in bytes. */
	targetBytes: number;
	keepAudio: boolean;
	/** Largest short side to allow, or 0 for no limit. */
	maxShortSide: number;
}

/** How many bits of each codec it takes to match one bit of H.264, roughly. */
const EFFICIENCY: Record<string, number> = { avc: 1, vp9: 0.7, vp8: 1.1, av1: 0.55, hevc: 0.6 };
/** Below this many H.264 bits per pixel per frame, a size looks blocky: go smaller instead. */
const MIN_BITS_PER_PIXEL = 0.045;
/** Container overhead and encoder overshoot: aim this far under the target. */
const SAFETY = 0.92;
const MIN_VIDEO_BITRATE = 60_000;

export function audioRate(codec: string, channels: number, videoBudget: number): number {
	// Spend less on sound when the budget is tight.
	const base = videoBudget < 500_000 ? 64_000 : videoBudget < 1_500_000 ? 96_000 : 128_000;
	const scaled = codec === 'opus' ? Math.round(base * 0.75) : base;
	return channels === 1 ? Math.round(scaled * 0.6) : scaled;
}

/** The target size in bytes for a preset, or for a custom number of MB. */
export function targetBytes(preset: string, sourceBytes: number, customMb: number): number {
	const p = PRESETS.find((x) => x.id === preset);
	if (p?.bytes) return p.bytes;
	if (p?.fraction) return Math.round(sourceBytes * p.fraction);
	if (!Number.isFinite(customMb) || customMb <= 0) throw new Error('Enter a size in MB.');
	return Math.round(customMb * MB);
}

export function planCompression(info: MediaInfo, options: CompressOptions, caps: Capabilities): ExportPlan {
	const video = info.video;
	if (!video) throw new Error('This file has no video. Use Trim & Convert to make audio smaller.');
	if (!video.decodable) throw new Error("This browser can't decode this video, so it can't re-encode it.");
	if (!(info.duration > 0)) throw new Error("Can't tell how long this video is.");

	// MP4 with H.264 plays everywhere; WebM is the fallback where H.264 can't be encoded.
	let format: 'mp4' | 'webm';
	let vcodec: string;
	let acodec: string | null = null;
	if (caps.video.includes('avc')) {
		format = 'mp4';
		vcodec = 'avc';
		acodec = caps.audio.includes('aac') ? 'aac' : caps.audio.includes('opus') ? 'opus' : null;
	} else {
		format = 'webm';
		vcodec = ['vp9', 'vp8', 'av1'].find((c) => caps.video.includes(c)) ?? '';
		if (!vcodec) throw new Error("This browser can't encode video. Try Chrome, Edge or a recent Safari.");
		acodec = caps.audio.includes('opus') ? 'opus' : caps.audio.includes('vorbis') ? 'vorbis' : null;
	}

	const notes: string[] = [];
	const budget = (options.targetBytes * 8 * SAFETY) / info.duration; // bits per second, everything
	const withAudio = options.keepAudio && !!info.audio && info.audio.decodable;
	if (options.keepAudio && info.audio && !info.audio.decodable)
		notes.push("This browser can't decode the sound, so the video will be silent.");
	if (withAudio && !acodec) notes.push("This browser can't encode audio here, so the video will be silent.");
	const audioBits = withAudio && acodec ? audioRate(acodec, info.audio!.channels, budget) : 0;
	const videoBits = Math.round(budget - audioBits);
	if (videoBits < MIN_VIDEO_BITRATE) {
		const smallest = Math.ceil(((MIN_VIDEO_BITRATE + audioBits) * info.duration) / 8 / SAFETY / MB);
		throw new Error(
			`That's too small for ${Math.round(info.duration)} seconds of video. Aim for at least ${smallest} MB${withAudio ? ', or remove the sound' : ''}, or trim it first.`,
		);
	}

	// The biggest standard size (or the original) the bitrate can keep sharp.
	const fps = Math.min(60, Math.max(10, video.frameRate ?? 30));
	const h264Bits = videoBits / (EFFICIENCY[vcodec] ?? 1);
	const shortSide = Math.min(video.width, video.height);
	const candidates = [shortSide, ...RESOLUTIONS.filter((r) => r < shortSide)].filter(
		(r) => !options.maxShortSide || r <= options.maxShortSide,
	);
	if (!candidates.length) candidates.push(Math.min(shortSide, options.maxShortSide || shortSide));
	let chosen = candidates.at(-1)!;
	for (const r of candidates) {
		const size = scaledSize(video.width, video.height, r);
		if (h264Bits / (size.width * size.height * fps) >= MIN_BITS_PER_PIXEL) {
			chosen = r;
			break;
		}
	}
	const size = scaledSize(video.width, video.height, chosen);
	if (size.width !== video.width || size.height !== video.height)
		notes.push(`Scaled down to ${size.width} × ${size.height} so it stays sharp at this size.`);
	else if (chosen === candidates.at(-1) && h264Bits / (size.width * size.height * fps) < MIN_BITS_PER_PIXEL)
		notes.push(
			'This is a big squeeze: expect some blockiness. A larger target or a shorter clip will look better.',
		);

	if (options.targetBytes >= info.size)
		notes.push('The video is already under this size; compressing may not make it smaller.');

	const sourceVideoBits = video.bitrate ?? (info.size * 8) / info.duration;
	// Never spend more than the original used (adjusted for codec): it can't add quality back.
	const cap = Math.round(
		sourceVideoBits *
			((size.width * size.height) / (video.width * video.height)) *
			((EFFICIENCY[vcodec] ?? 1) / (EFFICIENCY[video.codec ?? ''] ?? 1)),
	);
	const finalVideoBits = Math.max(MIN_VIDEO_BITRATE, Math.min(videoBits, cap > 0 ? cap : videoBits));

	return {
		format,
		extension: format,
		mimeType: format === 'mp4' ? 'video/mp4' : 'video/webm',
		video: {
			action: 'encode',
			codec: vcodec,
			bitrate: finalVideoBits,
			width: size.width,
			height: size.height,
		},
		audio: withAudio && acodec ? { action: 'encode', codec: acodec, bitrate: audioBits } : null,
		start: 0,
		end: info.duration,
		snappedBy: 0,
		notes,
		estimatedBytes: Math.round(((finalVideoBits + audioBits) * info.duration) / 8 / 0.97),
	};
}

export function compressedName(name: string, ext: string): string {
	const base = name.replace(/\.[^.]+$/, '') || 'video';
	return `${base}-compressed.${ext}`;
}
