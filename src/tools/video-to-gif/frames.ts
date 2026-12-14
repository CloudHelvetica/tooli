/**
 * Video frames as RGBA pixels for the GIF encoder. Decodes with Mediabunny (WebCodecs) when the
 * browser can decode the video track, and otherwise seeks a hidden <video> element and copies
 * each frame from a canvas. Browser only.
 */
import { CanvasSink } from 'mediabunny';
import type { OpenedMedia } from '~/lib/media-input';
import type { Size } from './logic';

export interface FrameReader {
	/** RGBA pixels (size.width × size.height × 4) for each time, in order. */
	frames(times: number[], signal: AbortSignal): AsyncGenerator<Uint8ClampedArray>;
	dispose(): void;
}

function context(width: number, height: number): CanvasRenderingContext2D {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error("This browser couldn't create a canvas to read the video's frames.");
	return ctx;
}

/** Frames decoded with WebCodecs: fast, exact and independent of playback. */
export function decodedFrames(media: OpenedMedia, size: Size): FrameReader {
	const track = media.video;
	if (!track) throw new Error('This file has no video in it.');
	const sink = new CanvasSink(track, { width: size.width, height: size.height, fit: 'fill', poolSize: 2 });
	const ctx = context(size.width, size.height);
	return {
		async *frames(times, signal) {
			let last: Uint8ClampedArray | null = null;
			for await (const wrapped of sink.canvasesAtTimestamps(times)) {
				if (signal.aborted) return;
				if (wrapped) {
					ctx.drawImage(wrapped.canvas, 0, 0);
					last = ctx.getImageData(0, 0, size.width, size.height).data;
				} else if (!last) {
					// Before the first frame (some files start a little late): use the first one.
					const first = await sink.getCanvas(await track.getFirstTimestamp());
					if (first) ctx.drawImage(first.canvas, 0, 0);
					last = ctx.getImageData(0, 0, size.width, size.height).data;
				}
				yield last!.slice();
			}
		},
		dispose() {},
	};
}

function once(target: EventTarget, ok: string, signal: AbortSignal, timeout = 15_000): Promise<void> {
	return new Promise((resolve, reject) => {
		const done = (fn: () => void) => {
			clearTimeout(timer);
			target.removeEventListener(ok, onOk);
			target.removeEventListener('error', onError);
			signal.removeEventListener('abort', onAbort);
			fn();
		};
		const onOk = () => done(resolve);
		const onError = () => done(() => reject(new Error("This browser couldn't read the video's frames.")));
		const onAbort = () => done(resolve);
		const timer = setTimeout(
			() =>
				done(() =>
					reject(new Error('The video took too long to seek. Try a shorter part or another browser.')),
				),
			timeout,
		);
		target.addEventListener(ok, onOk);
		target.addEventListener('error', onError);
		signal.addEventListener('abort', onAbort);
	});
}

/**
 * Frames taken by seeking a <video> element, for videos the browser plays but WebCodecs can't
 * decode. Slower, and the exact frame shown after a seek is up to the browser.
 */
export async function seekedFrames(file: File, size: Size, signal: AbortSignal): Promise<FrameReader> {
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.preload = 'auto';
	const url = URL.createObjectURL(file);
	video.src = url;
	const dispose = () => {
		video.removeAttribute('src');
		video.load();
		URL.revokeObjectURL(url);
	};
	try {
		if (video.readyState < 2) await once(video, 'loadeddata', signal);
	} catch (err) {
		dispose();
		throw err;
	}
	const ctx = context(size.width, size.height);
	return {
		async *frames(times, signal) {
			for (const time of times) {
				if (signal.aborted) return;
				video.currentTime = time;
				await once(video, 'seeked', signal);
				if (signal.aborted) return;
				ctx.drawImage(video, 0, 0, size.width, size.height);
				yield ctx.getImageData(0, 0, size.width, size.height).data;
			}
		},
		dispose,
	};
}

/** What the browser's own player makes of a file: its size and length, or null if it can't play it. */
export async function probeVideoElement(
	file: File,
): Promise<{ width: number; height: number; duration: number } | null> {
	const video = document.createElement('video');
	video.muted = true;
	video.preload = 'metadata';
	const url = URL.createObjectURL(file);
	video.src = url;
	try {
		await once(video, 'loadedmetadata', new AbortController().signal, 10_000);
		const { videoWidth: width, videoHeight: height, duration } = video;
		return width > 0 && height > 0 && Number.isFinite(duration) && duration > 0
			? { width, height, duration }
			: null;
	} catch {
		return null;
	} finally {
		video.removeAttribute('src');
		video.load();
		URL.revokeObjectURL(url);
	}
}
