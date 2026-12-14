/**
 * Pure logic for Trim & Convert: which formats a file can become, whether each track can be
 * copied as it is or must be re-encoded, output sizes, bitrates and names. The browser module
 * (convert.ts) runs the plan with Mediabunny.
 */
import { splitName } from '~/lib/file-utils';
import {
	codecLabel,
	CONTAINERS,
	isPcm,
	type AudioInfo,
	type MediaInfo,
	type VideoInfo,
} from '~/lib/media-info';
import { formatLength, formatTime, type TimeRange } from '~/lib/media-time';

/** What the user asked for. */
export type TargetId = 'same' | 'mp4' | 'webm' | 'audio' | 'm4a' | 'ogg' | 'wav';
export type QualityId = 'keep' | 'high' | 'medium' | 'low';

/** Containers Mediabunny writes; m4a and mka are MP4 and Matroska holding only audio. */
export type OutputFormat =
	'mp4' | 'mov' | 'm4a' | 'webm' | 'mkv' | 'mka' | 'mp3' | 'wav' | 'ogg' | 'flac' | 'aac' | 'ts';

const PCM_BASE = ['pcm-s16', 'pcm-s24', 'pcm-s32', 'pcm-f32'];
const PCM_BE = ['pcm-s16be', 'pcm-s24be', 'pcm-s32be', 'pcm-f32be'];
const VIDEO = ['avc', 'hevc', 'vp9', 'av1', 'vp8', 'prores'];
const COMPRESSED_AUDIO = ['aac', 'opus', 'mp3', 'vorbis', 'flac', 'ac3', 'eac3', 'dts', 'truehd'];
const ISOBMFF_AUDIO = [...COMPRESSED_AUDIO, ...PCM_BASE, ...PCM_BE, 'pcm-f64', 'pcm-f64be'];
const MATROSKA_AUDIO = [
	...COMPRESSED_AUDIO,
	...PCM_BASE,
	'pcm-s16be',
	'pcm-s24be',
	'pcm-s32be',
	'pcm-f64',
	'pcm-u8',
];

/** Each output: file extension, MIME type and the codecs it can hold (as Mediabunny writes them). */
export const OUTPUTS: Record<OutputFormat, { ext: string; mime: string; video: string[]; audio: string[] }> =
	{
		mp4: { ext: 'mp4', mime: 'video/mp4', video: VIDEO, audio: ISOBMFF_AUDIO },
		mov: {
			ext: 'mov',
			mime: 'video/quicktime',
			video: VIDEO,
			audio: [...ISOBMFF_AUDIO, 'pcm-u8', 'pcm-s8', 'ulaw', 'alaw'],
		},
		m4a: { ext: 'm4a', mime: 'audio/mp4', video: [], audio: ISOBMFF_AUDIO },
		webm: { ext: 'webm', mime: 'video/webm', video: ['vp8', 'vp9', 'av1'], audio: ['opus', 'vorbis'] },
		mkv: { ext: 'mkv', mime: 'video/x-matroska', video: VIDEO, audio: MATROSKA_AUDIO },
		mka: { ext: 'mka', mime: 'audio/x-matroska', video: [], audio: MATROSKA_AUDIO },
		mp3: { ext: 'mp3', mime: 'audio/mpeg', video: [], audio: ['mp3'] },
		wav: {
			ext: 'wav',
			mime: 'audio/wav',
			video: [],
			audio: [...PCM_BASE, 'pcm-f64', 'pcm-u8', 'ulaw', 'alaw'],
		},
		ogg: { ext: 'ogg', mime: 'audio/ogg', video: [], audio: ['opus', 'vorbis'] },
		flac: { ext: 'flac', mime: 'audio/flac', video: [], audio: ['flac'] },
		aac: { ext: 'aac', mime: 'audio/aac', video: [], audio: ['aac'] },
		ts: {
			ext: 'ts',
			mime: 'video/mp2t',
			video: ['avc', 'hevc'],
			audio: ['aac', 'mp3', 'ac3', 'eac3', 'dts'],
		},
	};

export const TARGETS: Record<TargetId, { label: string; video: boolean }> = {
	same: { label: 'Same format as the original', video: true },
	mp4: { label: 'MP4 (H.264 + AAC)', video: true },
	webm: { label: 'WebM (VP9 + Opus)', video: true },
	audio: { label: 'Audio only, as it is', video: false },
	m4a: { label: 'M4A audio (AAC)', video: false },
	ogg: { label: 'Ogg audio (Opus)', video: false },
	wav: { label: 'WAV (uncompressed audio)', video: false },
};

export const QUALITIES: Record<QualityId, string> = {
	keep: 'Same as the original',
	high: 'High',
	medium: 'Medium',
	low: 'Low (smallest file)',
};

/** Standard heights (the short side, for portrait video) offered when scaling down. */
export const RESOLUTIONS = [2160, 1440, 1080, 720, 480, 360, 240];

/** Codecs this browser can encode (from WebCodecs). PCM for WAV is always available. */
export interface Capabilities {
	video: string[];
	audio: string[];
}

export interface ExportOptions {
	target: TargetId;
	range: TimeRange;
	/** Short side in pixels to scale down to, or 0 for the original size. */
	resolution: number;
	quality: QualityId;
	/** Keep the audio track in a video output. */
	keepAudio: boolean;
	/** Re-encode the video so it starts exactly at the start, rather than at the keyframe before it. */
	exactCut: boolean;
}

export type TrackPlan =
	| { action: 'copy'; codec: string }
	| { action: 'encode'; codec: string; bitrate: number; width?: number; height?: number };

export interface ExportPlan {
	format: OutputFormat;
	extension: string;
	mimeType: string;
	video: TrackPlan | null;
	audio: TrackPlan | null;
	/** The trim range to ask for: `start` is moved back to a keyframe when video is copied. */
	start: number;
	end: number;
	/** How far the start moved back to reach a keyframe (0 when it didn't). */
	snappedBy: number;
	/** Plain-English notes about what will happen, for the page to show. */
	notes: string[];
	estimatedBytes: number;
}

const has = (list: readonly string[], codec: string | null): codec is string =>
	!!codec && list.includes(codec);

/** The container a copy of just this audio codec goes in. */
export function audioContainerFor(codec: string | null): OutputFormat {
	if (codec === 'aac') return 'm4a';
	if (codec === 'mp3') return 'mp3';
	if (codec === 'opus' || codec === 'vorbis') return 'ogg';
	if (codec === 'flac') return 'flac';
	if (codec && OUTPUTS.wav.audio.includes(codec)) return 'wav';
	return 'mka';
}

/** The output format a target writes for this file, or null when it can't be written. */
export function outputFormatFor(target: TargetId, info: MediaInfo): OutputFormat | null {
	switch (target) {
		case 'same':
			if (!info.container) return null;
			// A video container holding only audio keeps its family but gets an audio name.
			if (!info.video && info.container === 'mp4') return 'm4a';
			if (!info.video && info.container === 'mkv') return 'mka';
			return info.container;
		case 'audio':
			return info.audio ? audioContainerFor(info.audio.codec) : null;
		case 'mp4':
		case 'webm':
			return info.video ? target : null;
		default:
			return info.audio ? target : null;
	}
}

export interface TargetChoice {
	id: TargetId;
	label: string;
	/** Why it can't be chosen, if it can't. */
	disabled?: string;
}

/** The targets to offer for a file: video targets only for video, audio targets when there is audio. */
export function targetChoices(info: MediaInfo): TargetChoice[] {
	const ids: TargetId[] = info.video
		? ['same', 'mp4', 'webm', 'audio', 'm4a', 'ogg', 'wav']
		: ['same', 'm4a', 'ogg', 'wav'];
	return ids.map((id) => {
		let label = TARGETS[id].label;
		if (id === 'same' && info.container) label = `Same format (${CONTAINERS[info.container].label})`;
		if (id === 'audio' && info.audio) label = `Audio only, as it is (${codecLabel(info.audio.codec)})`;
		const choice: TargetChoice = { id, label };
		if (!outputFormatFor(id, info)) {
			choice.disabled =
				id === 'same'
					? `This tool can read ${info.formatName} files but not write them: choose another format.`
					: 'This file has no audio.';
		}
		return choice;
	});
}

/** Scale (never up) so the short side is `shortSide`, keeping the aspect ratio, in even pixels. */
export function scaledSize(
	width: number,
	height: number,
	shortSide: number,
): { width: number; height: number } {
	const short = Math.min(width, height);
	if (!shortSide || shortSide >= short) return { width, height };
	const scale = shortSide / short;
	const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
	return { width: even(width * scale), height: even(height * scale) };
}

/** Sizes to offer: the original, then each standard size smaller than it. */
export function resolutionChoices(
	video: Pick<VideoInfo, 'width' | 'height'>,
): { value: number; label: string }[] {
	const short = Math.min(video.width, video.height);
	return [
		{ value: 0, label: `Original (${video.width} × ${video.height})` },
		...RESOLUTIONS.filter((r) => r < short).map((r) => {
			const size = scaledSize(video.width, video.height, r);
			return { value: r, label: `${r}p (${size.width} × ${size.height})` };
		}),
	];
}

/** How many bits of each codec it takes to match one bit of H.264, roughly. */
const EFFICIENCY: Record<string, number> = { avc: 1, vp8: 1.1, vp9: 0.7, hevc: 0.6, av1: 0.55, prores: 8 };
const BITS_PER_PIXEL: Record<QualityId, number> = { keep: 0.1, high: 0.1, medium: 0.06, low: 0.035 };

/**
 * A video bitrate in bits per second for this size, frame rate and quality. Never more than the
 * original needs (adjusted for the codec), and at least 100 kbps.
 */
export function videoBitrate(
	width: number,
	height: number,
	frameRate: number | null,
	quality: QualityId,
	codec: string,
	source?: { bitrate: number | null; codec: string | null; width: number; height: number },
): number {
	const fps = Math.min(60, Math.max(10, frameRate ?? 30));
	const factor = EFFICIENCY[codec] ?? 1;
	let bitrate = width * height * fps * BITS_PER_PIXEL[quality] * factor;
	if (source?.bitrate) {
		const pixels = (width * height) / Math.max(1, source.width * source.height);
		const equivalent = source.bitrate * pixels * (factor / (EFFICIENCY[source.codec ?? ''] ?? 1));
		bitrate = quality === 'keep' ? equivalent : Math.min(bitrate, equivalent);
	}
	return Math.max(100_000, Math.round(bitrate / 1000) * 1000);
}

const AUDIO_RATES: Record<string, Record<QualityId, number>> = {
	aac: { keep: 160_000, high: 192_000, medium: 128_000, low: 96_000 },
	opus: { keep: 128_000, high: 160_000, medium: 96_000, low: 64_000 },
	vorbis: { keep: 160_000, high: 192_000, medium: 128_000, low: 96_000 },
};

/** An audio bitrate for a compressed codec (stereo rates; mono gets 60%). PCM returns its exact rate. */
export function audioBitrate(
	codec: string,
	quality: QualityId,
	audio: Pick<AudioInfo, 'sampleRate' | 'channels' | 'bitrate'>,
): number {
	if (isPcm(codec)) return pcmBitrate(codec, audio.sampleRate, audio.channels);
	const rates = AUDIO_RATES[codec] ?? AUDIO_RATES.aac!;
	let rate = rates[quality];
	if (quality === 'keep' && audio.bitrate) rate = Math.min(rates.high, Math.max(rates.low, audio.bitrate));
	if (audio.channels === 1) rate = Math.round(rate * 0.6);
	return rate;
}

function pcmBitrate(codec: string, sampleRate: number, channels: number): number {
	const bits = Number(/(\d+)/.exec(codec)?.[1] ?? 8);
	return sampleRate * channels * bits;
}

/** Best guesses at each track's bitrate, from the file's metadata or its size. */
export function sourceBitrates(info: MediaInfo): { video: number; audio: number } {
	const total = info.duration > 0 ? (info.size * 8) / info.duration : 0;
	let audio = 0;
	if (info.audio) {
		audio =
			info.audio.bitrate ??
			(isPcm(info.audio.codec)
				? pcmBitrate(info.audio.codec!, info.audio.sampleRate, info.audio.channels)
				: info.video
					? Math.min(160_000, total / 4)
					: total);
	}
	const video = info.video ? (info.video.bitrate ?? Math.max(0, total - audio)) : 0;
	return { video, audio };
}

/** The encoders to try for a target, in order of preference. */
function preferences(target: TargetId, kind: 'video' | 'audio', sourceCodec: string | null): string[] {
	if (kind === 'video') {
		if (target === 'mp4') return ['avc'];
		if (target === 'webm') return ['vp9', 'vp8', 'av1'];
		return sourceCodec ? [sourceCodec] : [];
	}
	if (target === 'mp4') return ['aac', 'opus'];
	if (target === 'm4a') return ['aac'];
	if (target === 'webm' || target === 'ogg') return ['opus', 'vorbis'];
	if (target === 'wav') return ['pcm-s16'];
	return sourceCodec ? [sourceCodec] : [];
}

/** Whether this browser can encode `codec` (PCM is always possible). */
const canEncode = (codec: string, list: string[]) => isPcm(codec) || list.includes(codec);

/**
 * Work out how to export: each track copied as it is when the format allows (fast, no quality
 * lost) or re-encoded, where the cut starts, and roughly how big the file will be.
 *
 * `keyframe` is where a copy of the video would have to start: the last keyframe at or before the
 * start, or one less than a frame after it when that is the first frame from the start on (null
 * when unknown or there is no video). Throws an Error with a readable message when the export
 * isn't possible here.
 */
export function planExport(
	info: MediaInfo,
	options: ExportOptions,
	caps: Capabilities,
	keyframe: number | null,
): ExportPlan {
	const { target, range } = options;
	const format = outputFormatFor(target, info);
	if (!format) {
		if (target === 'same')
			throw new Error(
				`This tool can read ${info.formatName} files but not write them: choose another format.`,
			);
		throw new Error(
			TARGETS[target].video ? 'This file has no video. Choose an audio format.' : 'This file has no audio.',
		);
	}
	const output = OUTPUTS[format];
	const notes: string[] = [];
	const sources = sourceBitrates(info);

	// ----- Video -----
	let video: TrackPlan | null = null;
	let start = range.start;
	let snappedBy = 0;
	if (info.video && output.video.length) {
		const source = info.video;
		const wanted = preferences(target, 'video', source.codec);
		const size = scaledSize(source.width, source.height, options.resolution);
		const resized = size.width !== source.width || size.height !== source.height;
		const offKeyframe = keyframe !== null && range.start - keyframe > 0.001;
		const copyable = has(output.video, source.codec) && wanted.includes(source.codec);
		const encode = !copyable || resized || options.quality !== 'keep' || (options.exactCut && offKeyframe);
		if (!encode) {
			video = { action: 'copy', codec: source.codec! };
			// The first frame from the start is a keyframe a moment later: start there, nothing is lost.
			if (keyframe !== null && keyframe > range.start) start = keyframe;
			if (offKeyframe) {
				start = keyframe;
				snappedBy = range.start - keyframe;
				notes.push(
					`Without re-encoding, video can only start on a keyframe, so the copy starts at ${formatTime(keyframe)}: ${formatLength(snappedBy)} before your start. Turn on "Exact cut" to start at ${formatTime(range.start)} (slower: the video is re-encoded).`,
				);
			}
		} else {
			if (!source.decodable) {
				throw new Error(
					`This browser can't decode ${codecLabel(source.codec)} video, so it can only copy it as it is: choose "Same format", the original size and quality, and turn off "Exact cut".`,
				);
			}
			const codec = wanted.find((c) => has(output.video, c) && canEncode(c, caps.video));
			if (!codec) {
				const names = wanted.map(codecLabel).join(' or ');
				throw new Error(
					target === 'mp4'
						? `This browser can't encode H.264 video. Choose WebM instead${copyable ? ', or keep the original size and quality to copy the video as it is' : ''}.`
						: `This browser can't encode ${names} video${copyable ? ': keep the original size and quality to copy it as it is' : ''}. Choose MP4 or WebM instead.`,
				);
			}
			const bitrate = videoBitrate(size.width, size.height, source.frameRate, options.quality, codec, {
				bitrate: sources.video || null,
				codec: source.codec,
				width: source.width,
				height: source.height,
			});
			video = { action: 'encode', codec, bitrate, width: size.width, height: size.height };
		}
	}

	// ----- Audio -----
	let audio: TrackPlan | null = null;
	const wantsAudio = info.audio && (!TARGETS[target].video || options.keepAudio || !info.video);
	if (info.audio && wantsAudio) {
		const source = info.audio;
		const wanted = preferences(target, 'audio', source.codec);
		const audioOnlyTarget = !output.video.length;
		// Take the first workable choice in order of preference: copying the source counts when it
		// is that choice. So an MP4 gets AAC where the browser can encode it, and keeps Opus where
		// it can't. In a video, quality is about the picture: audio that fits is copied.
		const keepAsIs = target === 'audio' || !audioOnlyTarget || options.quality === 'keep';
		let choice: { codec: string; copy: boolean } | null = null;
		for (const codec of wanted) {
			if (!has(output.audio, codec)) continue;
			if (codec === source.codec && keepAsIs) choice = { codec, copy: true };
			else if (source.decodable && canEncode(codec, caps.audio)) choice = { codec, copy: false };
			if (choice) break;
		}
		if (!choice) {
			if (target === 'audio') {
				throw new Error(
					`${codecLabel(source.codec)} audio can't be saved on its own here. Choose M4A, Ogg or WAV.`,
				);
			}
			if (!source.decodable) {
				throw new Error(
					`This browser can't decode ${codecLabel(source.codec)} audio, so it can't be converted. Choose "Same format" to copy it as it is.`,
				);
			}
			throw new Error(
				target === 'm4a'
					? "This browser can't encode AAC audio. Choose Ogg (Opus) or WAV instead."
					: `This browser can't encode ${wanted.map(codecLabel).join(' or ')} audio. Choose another format.`,
			);
		}
		if (target === 'mp4' && choice.codec !== 'aac') {
			notes.push(
				`This browser can't encode AAC audio, so the MP4's audio is ${codecLabel(choice.codec)}. It plays in browsers, VLC and on Android, but some Apple apps can't play it.`,
			);
		}
		audio = choice.copy
			? { action: 'copy', codec: choice.codec }
			: {
					action: 'encode',
					codec: choice.codec,
					bitrate: audioBitrate(choice.codec, audioOnlyTarget ? options.quality : 'keep', source),
				};
	}
	if (!video && !audio)
		throw new Error('There is nothing to export: turn on "Keep audio" or choose a video format.');

	// ----- Notes and size -----
	const extra = info.tracks.length - (info.video ? 1 : 0) - (info.audio ? 1 : 0);
	if (extra > 0) {
		notes.push(
			`Only the main video and audio tracks are kept: this file has ${extra} other track${extra === 1 ? '' : 's'} (such as subtitles or other languages).`,
		);
	}
	if (info.video && output.video.length && !video) notes.push('The video is left out.');
	if (info.audio && !audio && info.video) notes.push('The audio is removed.');
	if (video?.action !== 'encode' && audio?.action !== 'encode') {
		notes.unshift('Nothing is re-encoded, so this is quick and keeps the original quality.');
	}

	const seconds = range.end - start;
	const bitsOf = (plan: TrackPlan | null, sourceRate: number) =>
		!plan ? 0 : plan.action === 'copy' ? sourceRate : plan.bitrate;
	const bits = (bitsOf(video, sources.video) + bitsOf(audio, sources.audio)) * Math.max(0, seconds);
	// About 1% for the container, plus its header.
	const estimatedBytes = Math.round((bits / 8) * 1.01 + 1024);

	return {
		format,
		extension: output.ext,
		mimeType: output.mime,
		video,
		audio,
		start,
		end: range.end,
		snappedBy,
		notes,
		estimatedBytes,
	};
}

/** One line for each track: "Video: copied (H.264)" or "Video: H.264 at 1280 × 720, 2.5 Mbps". */
export function describePlan(plan: ExportPlan): string[] {
	const describe = (kind: string, track: TrackPlan | null) => {
		if (!track) return null;
		if (track.action === 'copy') return `${kind}: ${codecLabel(track.codec)}, copied as it is`;
		const size = track.width && track.height ? ` at ${track.width} × ${track.height}` : '';
		const rate = isPcm(track.codec) ? '' : `, about ${Math.round(track.bitrate / 1000)} kbps`;
		return `${kind}: re-encoded to ${codecLabel(track.codec)}${size}${rate}`;
	};
	return [describe('Video', plan.video), describe('Audio', plan.audio)].filter(
		(line): line is string => !!line,
	);
}

/** "holiday.mov" → "holiday-trimmed.mp4" (or "-converted" when the whole file is kept). */
export function outputName(name: string, plan: ExportPlan, trimmed: boolean): string {
	const base = splitName(name)[0] || 'media';
	return `${base}-${trimmed ? 'trimmed' : 'converted'}.${plan.extension}`;
}

/** Why Mediabunny left a track out, in plain English. */
export function discardMessage(kind: 'video' | 'audio', reason: string, codec: string | null): string {
	const what = `The ${codecLabel(codec)} ${kind}`;
	switch (reason) {
		case 'undecodable_source_codec':
			return `${what} can't be decoded by this browser.`;
		case 'no_encodable_target_codec':
			return `${what} can't be converted: this browser has no encoder this format can hold.`;
		case 'cannot_copy':
			return `${what} can't be copied into this format without re-encoding.`;
		case 'unknown_source_codec':
			return `The ${kind} uses a codec this tool doesn't know.`;
		default:
			return `The ${kind} track was left out.`;
	}
}
