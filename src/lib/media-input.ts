/**
 * Read audio and video files in the browser with Mediabunny (MPL-2.0, WebCodecs-based): what is
 * in them, where their keyframes are, and frames for thumbnails. Browser only.
 *
 * Mediabunny is large, so pages import this module with `import()` when the first file arrives.
 * Files are read in slices from the File object and never leave the device.
 */
import {
	ALL_FORMATS,
	AudioBufferSink,
	BlobSource,
	CanvasSink,
	EncodedPacketSink,
	getEncodableAudioCodecs,
	getEncodableVideoCodecs,
	Input,
	type InputAudioTrack,
	type InputVideoTrack,
} from 'mediabunny';
import {
	accumulatePeaks,
	containerFromFormatName,
	type AudioInfo,
	type MediaInfo,
	type VideoInfo,
} from './media-info';

export interface OpenedMedia {
	file: File;
	input: Input;
	info: MediaInfo;
	video: InputVideoTrack | null;
	audio: InputAudioTrack | null;
}

export const UNREADABLE_MESSAGE =
	"This file isn't audio or video this tool can read. It opens MP4, MOV, WebM, MKV, MP3, WAV, Ogg, FLAC and AAC files.";

async function videoInfo(track: InputVideoTrack): Promise<VideoInfo> {
	const [codec, width, height, decodable] = await Promise.all([
		track.getCodec(),
		track.getDisplayWidth(),
		track.getDisplayHeight(),
		track.canDecode().catch(() => false),
	]);
	let frameRate: number | null = null;
	try {
		const metrics = await track.computeFrameRateMetrics({ targetPacketCount: 120 });
		frameRate = Number.isFinite(metrics.bestGuessFrameRate) ? metrics.bestGuessFrameRate : null;
	} catch {
		// Leave it unknown.
	}
	const bitrate =
		(await track.getAverageBitrate().catch(() => null)) ?? (await track.getBitrate().catch(() => null));
	return { codec, width, height, frameRate, bitrate: bitrate || null, decodable };
}

async function audioInfo(track: InputAudioTrack): Promise<AudioInfo> {
	const [codec, sampleRate, channels, decodable] = await Promise.all([
		track.getCodec(),
		track.getSampleRate(),
		track.getNumberOfChannels(),
		track.canDecode().catch(() => false),
	]);
	const bitrate =
		(await track.getAverageBitrate().catch(() => null)) ?? (await track.getBitrate().catch(() => null));
	return { codec, sampleRate, channels, bitrate: bitrate || null, decodable };
}

/** Open a file and describe it. Throws an Error with a readable message for anything unreadable. */
export async function openMedia(file: File): Promise<OpenedMedia> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		if (!(await input.canRead())) throw new Error(UNREADABLE_MESSAGE);
		const format = await input.getFormat();
		const [tracks, video, audio] = await Promise.all([
			input.getTracks(),
			input.getPrimaryVideoTrack(),
			input.getPrimaryAudioTrack(),
		]);
		if (!video && !audio) throw new Error('This file has no audio or video tracks.');
		const duration = await input.computeDuration(video && audio ? [video, audio] : undefined);
		if (!(duration > 0)) throw new Error('This file is empty: it has no audio or video in it.');
		const info: MediaInfo = {
			container: containerFromFormatName(format.name),
			formatName: format.name,
			duration,
			size: file.size,
			video: video ? await videoInfo(video) : null,
			audio: audio ? await audioInfo(audio) : null,
			tracks: await Promise.all(
				tracks.map(async (track) => ({
					type: track.type,
					codec: await track.getCodec(),
					language: await track.getLanguageCode(),
				})),
			),
		};
		return { file, input, info, video, audio };
	} catch (err) {
		input.dispose();
		if (err instanceof Error && err.message === UNREADABLE_MESSAGE) throw err;
		if (err instanceof Error && /no audio or video|is empty/.test(err.message)) throw err;
		throw new Error(`${UNREADABLE_MESSAGE} (${err instanceof Error ? err.message : String(err)})`);
	}
}

/**
 * The keyframe a copy starting at `time` must start from: the last one at or before it, or one
 * less than a frame after it (then it is the first frame from `time` on, and nothing is lost).
 * Null without video, or before the first keyframe.
 */
export async function startKeyframe(media: OpenedMedia, time: number): Promise<number | null> {
	if (!media.video) return null;
	const frame = media.info.video?.frameRate ? 1 / media.info.video.frameRate : 0.02;
	const sink = new EncodedPacketSink(media.video);
	const packet = await sink.getKeyPacket(time + frame * 0.95, { verifyKeyPackets: true });
	return packet ? packet.timestamp : null;
}

/** Codecs this browser can encode, among the ones the media tools offer. */
export async function encodableCodecs(): Promise<{ video: string[]; audio: string[] }> {
	const [video, audio] = await Promise.all([
		getEncodableVideoCodecs(['avc', 'vp9', 'vp8', 'av1']).catch(() => []),
		getEncodableAudioCodecs(['aac', 'opus', 'vorbis', 'flac', 'mp3']).catch(() => []),
	]);
	return { video, audio };
}

/**
 * Frames at the given times, scaled to `height` pixels, for thumbnails. Calls `draw` for each one
 * as it is decoded; stops early when `signal` aborts. Does nothing for audio or undecodable video.
 */
export async function drawFrames(
	media: OpenedMedia,
	times: number[],
	height: number,
	draw: (index: number, frame: HTMLCanvasElement | OffscreenCanvas) => void,
	signal?: AbortSignal,
): Promise<void> {
	if (!media.video || !media.info.video?.decodable) return;
	const sink = new CanvasSink(media.video, { height: Math.max(2, Math.round(height)) });
	let index = 0;
	for await (const wrapped of sink.canvasesAtTimestamps(times)) {
		if (signal?.aborted) return;
		if (wrapped) draw(index, wrapped.canvas);
		index++;
	}
}

/**
 * A waveform for the audio track: the loudest sample in each of `columns` slices. Decodes the
 * whole track, calling `update` with the peaks so far every quarter of a second or so.
 */
export async function audioPeaks(
	media: OpenedMedia,
	columns: number,
	update: (peaks: Float32Array) => void,
	signal?: AbortSignal,
): Promise<void> {
	if (!media.audio || !media.info.audio?.decodable) return;
	const sink = new AudioBufferSink(media.audio);
	const peaks = new Float32Array(columns);
	let shown = performance.now();
	for await (const { buffer, timestamp } of sink.buffers()) {
		if (signal?.aborted) return;
		const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
		accumulatePeaks(peaks, channels, timestamp, buffer.sampleRate, media.info.duration);
		if (performance.now() - shown > 250) {
			update(peaks);
			shown = performance.now();
		}
	}
	if (!signal?.aborted) update(peaks);
}
