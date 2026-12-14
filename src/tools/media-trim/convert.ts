/**
 * Runs an export plan (see logic.ts) with Mediabunny: copies or re-encodes each track with
 * WebCodecs, trims, and writes the new file in memory. Browser only.
 */
import {
	AdtsOutputFormat,
	BufferTarget,
	Conversion,
	ConversionCanceledError,
	FlacOutputFormat,
	MkvOutputFormat,
	MovOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	MpegTsOutputFormat,
	OggOutputFormat,
	Output,
	Quality,
	WavOutputFormat,
	WebMOutputFormat,
	type AudioCodec,
	type ConversionAudioOptions,
	type ConversionVideoOptions,
	type OutputFormat as MediabunnyFormat,
	type VideoCodec,
} from 'mediabunny';
import type { OpenedMedia } from '~/lib/media-input';
import { isPcm } from '~/lib/media-info';
import { discardMessage, type ExportPlan, type OutputFormat } from './logic';

/** Thrown when the user cancels an export. */
export class CancelledError extends Error {
	override name = 'CancelledError';
	constructor() {
		super('Cancelled.');
	}
}

function container(format: OutputFormat): MediabunnyFormat {
	switch (format) {
		case 'mp4':
		case 'm4a':
			return new Mp4OutputFormat();
		case 'mov':
			return new MovOutputFormat();
		case 'webm':
			return new WebMOutputFormat();
		case 'mkv':
		case 'mka':
			return new MkvOutputFormat();
		case 'mp3':
			return new Mp3OutputFormat();
		case 'wav':
			return new WavOutputFormat();
		case 'ogg':
			return new OggOutputFormat();
		case 'flac':
			return new FlacOutputFormat();
		case 'aac':
			return new AdtsOutputFormat();
		case 'ts':
			return new MpegTsOutputFormat();
	}
}

export interface ExportJob {
	/** Resolves with the new file, or rejects with a readable Error (CancelledError when cancelled). */
	result: Promise<Blob>;
	cancel(): void;
}

/** Start exporting. `onProgress` gets a fraction from 0 to 1. */
export function runExport(
	media: OpenedMedia,
	plan: ExportPlan,
	onProgress: (fraction: number) => void,
): ExportJob {
	let conversion: Conversion | null = null;
	let cancelled = false;

	const result = (async () => {
		const output = new Output({ format: container(plan.format), target: new BufferTarget() });
		const video: ConversionVideoOptions = !plan.video
			? { discard: true }
			: plan.video.action === 'copy'
				? {}
				: {
						codec: plan.video.codec as VideoCodec,
						quality: new Quality({ bitrate: plan.video.bitrate }),
						width: plan.video.width,
						height: plan.video.height,
						fit: 'fill',
						forceTranscode: true,
					};
		const audio: ConversionAudioOptions = !plan.audio
			? { discard: true }
			: plan.audio.action === 'copy'
				? {}
				: {
						codec: plan.audio.codec as AudioCodec,
						...(isPcm(plan.audio.codec) ? {} : { quality: new Quality({ bitrate: plan.audio.bitrate }) }),
						forceTranscode: true,
					};
		conversion = await Conversion.init({
			input: media.input,
			output,
			tracks: 'primary',
			trim: { start: plan.start, end: plan.end },
			video,
			audio,
			// The plan already moved a copied video's start to a keyframe; a small shift lets audio
			// packets line up with it, and lets formats without timestamps (MP3, WAV) start at zero.
			// Audio on its own starts at the first whole packet in the range, rather than reaching
			// back for the decoder's pre-roll (a quarter of a second of MP3 nobody asked for).
			copy: { shiftTolerance: 0.5, boundaryPolicy: plan.video ? 'expand' : 'shrink' },
			showWarnings: false,
		});
		if (cancelled) throw new CancelledError();
		const lost = conversion.discardedTracks.filter(
			(d) => d.reason !== 'discarded_by_user' && (d.track.type === 'video' ? plan.video : plan.audio),
		);
		if (!conversion.isValid || lost.length) {
			const messages = await Promise.all(
				lost.map(async (d) =>
					discardMessage(d.track.type === 'video' ? 'video' : 'audio', d.reason, await d.track.getCodec()),
				),
			);
			throw new Error(messages.join(' ') || "This file can't be exported in this format.");
		}
		conversion.onProgress = (fraction) => onProgress(Math.max(0, Math.min(1, fraction)));
		try {
			await conversion.execute();
		} catch (err) {
			if (cancelled || err instanceof ConversionCanceledError) throw new CancelledError();
			throw err;
		}
		const buffer = output.target.buffer;
		if (!buffer) throw new Error('The export produced no data.');
		return new Blob([buffer], { type: plan.mimeType });
	})();

	return {
		result,
		cancel() {
			cancelled = true;
			void conversion?.cancel();
		},
	};
}
