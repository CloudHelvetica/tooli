/**
 * What the audio and video tools know about a media file, and how to describe it in plain
 * English: containers, codec names, channel layouts, bitrates. Pure: the browser module
 * `~/lib/media-input` fills these in with Mediabunny.
 */

export type ContainerId = 'mp4' | 'mov' | 'webm' | 'mkv' | 'mp3' | 'wav' | 'ogg' | 'flac' | 'aac' | 'ts';

export interface VideoInfo {
	/** Mediabunny's codec id (avc, hevc, vp8, vp9, av1, prores) or null when unknown. */
	codec: string | null;
	/** Display size, after rotation and pixel aspect ratio. */
	width: number;
	height: number;
	/** Frames per second, or null when it varies or can't be told. */
	frameRate: number | null;
	/** Bits per second from the file's metadata, when it says. */
	bitrate: number | null;
	/** Whether this browser can decode it (needed to re-encode, preview frames or make a GIF). */
	decodable: boolean;
}

export interface AudioInfo {
	/** Mediabunny's codec id (aac, opus, mp3, vorbis, flac, pcm-s16…) or null when unknown. */
	codec: string | null;
	sampleRate: number;
	channels: number;
	bitrate: number | null;
	decodable: boolean;
}

export interface MediaInfo {
	/** The container, or null for formats the tools can read but not write. */
	container: ContainerId | null;
	/** The format's name as the reader reports it, e.g. "QuickTime File Format". */
	formatName: string;
	/** Seconds from 0 to the end of the longest track. */
	duration: number;
	/** File size in bytes. */
	size: number;
	/** The primary video and audio tracks, if any. */
	video: VideoInfo | null;
	audio: AudioInfo | null;
	/** Every track in the file, including ones the tools leave out (subtitles, other languages). */
	tracks: { type: 'video' | 'audio' | 'subtitle'; codec: string | null; language: string }[];
}

export const CONTAINERS: Record<ContainerId, { label: string; ext: string; mime: string }> = {
	mp4: { label: 'MP4', ext: 'mp4', mime: 'video/mp4' },
	mov: { label: 'QuickTime (MOV)', ext: 'mov', mime: 'video/quicktime' },
	webm: { label: 'WebM', ext: 'webm', mime: 'video/webm' },
	mkv: { label: 'Matroska (MKV)', ext: 'mkv', mime: 'video/x-matroska' },
	mp3: { label: 'MP3', ext: 'mp3', mime: 'audio/mpeg' },
	wav: { label: 'WAV', ext: 'wav', mime: 'audio/wav' },
	ogg: { label: 'Ogg', ext: 'ogg', mime: 'audio/ogg' },
	flac: { label: 'FLAC', ext: 'flac', mime: 'audio/flac' },
	aac: { label: 'AAC (ADTS)', ext: 'aac', mime: 'audio/aac' },
	ts: { label: 'MPEG transport stream', ext: 'ts', mime: 'video/mp2t' },
};

const FORMAT_NAMES: Record<string, ContainerId> = {
	MP4: 'mp4',
	'QuickTime File Format': 'mov',
	WebM: 'webm',
	Matroska: 'mkv',
	MP3: 'mp3',
	WAVE: 'wav',
	Ogg: 'ogg',
	FLAC: 'flac',
	ADTS: 'aac',
	'MPEG Transport Stream': 'ts',
};

/** The container for a Mediabunny input format name, or null for others (such as HLS). */
export function containerFromFormatName(name: string): ContainerId | null {
	return FORMAT_NAMES[name] ?? null;
}

const CODEC_LABELS: Record<string, string> = {
	avc: 'H.264',
	hevc: 'H.265 (HEVC)',
	vp8: 'VP8',
	vp9: 'VP9',
	av1: 'AV1',
	prores: 'ProRes',
	aac: 'AAC',
	opus: 'Opus',
	mp3: 'MP3',
	vorbis: 'Vorbis',
	flac: 'FLAC',
	ac3: 'Dolby Digital (AC-3)',
	eac3: 'Dolby Digital Plus (E-AC-3)',
	dts: 'DTS',
	truehd: 'Dolby TrueHD',
	ulaw: 'μ-law',
	alaw: 'A-law',
	webvtt: 'WebVTT subtitles',
};

/** A codec's everyday name: "H.264", "Opus", "PCM 16-bit"… */
export function codecLabel(codec: string | null): string {
	if (!codec) return 'Unknown codec';
	const pcm = /^pcm-([suf])(\d+)(be)?$/.exec(codec);
	if (pcm) {
		const [, kind, bits, be] = pcm;
		const type = kind === 'f' ? ' float' : kind === 'u' ? ' unsigned' : '';
		return `PCM ${bits}-bit${type}${be ? ' big-endian' : ''}`;
	}
	return CODEC_LABELS[codec] ?? codec.toUpperCase();
}

/** Whether a codec id is uncompressed PCM (or the telephone codecs WAV carries). */
export const isPcm = (codec: string | null): boolean => !!codec && /^(pcm-|ulaw$|alaw$)/.test(codec);

export function channelLabel(channels: number): string {
	if (channels === 1) return 'Mono';
	if (channels === 2) return 'Stereo';
	if (channels === 6) return '5.1 surround';
	if (channels === 8) return '7.1 surround';
	return `${channels} channels`;
}

/** "96 kbps", "4.2 Mbps". */
export function formatBitrate(bitsPerSecond: number): string {
	if (!Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return '—';
	if (bitsPerSecond >= 1_000_000) {
		const mbps = bitsPerSecond / 1_000_000;
		return `${mbps < 10 ? mbps.toFixed(1) : Math.round(mbps)} Mbps`;
	}
	return `${Math.max(1, Math.round(bitsPerSecond / 1000))} kbps`;
}

/** "29.97 fps", "30 fps". */
export function formatFrameRate(fps: number): string {
	const rounded = Math.round(fps * 100) / 100;
	return `${rounded} fps`;
}

/** One line about a video track: "H.264 · 1920 × 1080 · 30 fps · 4.2 Mbps". */
export function describeVideo(video: VideoInfo): string {
	const parts = [codecLabel(video.codec), `${video.width} × ${video.height}`];
	if (video.frameRate) parts.push(formatFrameRate(video.frameRate));
	if (video.bitrate) parts.push(formatBitrate(video.bitrate));
	return parts.join(' · ');
}

/** One line about an audio track: "AAC · 48 kHz · Stereo · 128 kbps". */
export function describeAudio(audio: AudioInfo): string {
	const parts = [codecLabel(audio.codec)];
	if (audio.sampleRate) parts.push(`${Math.round(audio.sampleRate / 100) / 10} kHz`);
	if (audio.channels) parts.push(channelLabel(audio.channels));
	if (audio.bitrate) parts.push(formatBitrate(audio.bitrate));
	return parts.join(' · ');
}

/**
 * File types the media tools open, for `accepts` in meta.ts and the file picker. Browsers report
 * no type for some of them (MKV on most systems), so the extensions are listed too.
 */
export const VIDEO_ACCEPTS = ['video/*', '.mp4', '.m4v', '.mov', '.webm', '.mkv'];
export const AUDIO_ACCEPTS = ['audio/*', '.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.aac', '.m4a'];

/**
 * Fold decoded samples into a waveform: `peaks` has one slot per column across `duration` seconds,
 * and keeps the loudest absolute sample that falls in each. `start` is the first sample's time.
 */
export function accumulatePeaks(
	peaks: Float32Array,
	channels: readonly Float32Array[],
	start: number,
	sampleRate: number,
	duration: number,
): void {
	const columns = peaks.length;
	if (!columns || !(duration > 0) || !(sampleRate > 0)) return;
	const columnsPerSample = columns / (duration * sampleRate);
	const offset = (start / duration) * columns;
	for (const data of channels) {
		for (let i = 0; i < data.length; i++) {
			const column = Math.floor(offset + i * columnsPerSample);
			if (column < 0 || column >= columns) continue;
			const value = Math.abs(data[i]!);
			if (value > peaks[column]!) peaks[column] = value;
		}
	}
}
