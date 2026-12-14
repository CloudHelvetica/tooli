/**
 * Video to GIF: the choices, which frames to take and how long each is shown, limits and size
 * estimates. Pure: no DOM.
 */
import { withExtension } from '~/lib/file-utils';
import type { TimeRange } from '~/lib/media-time';
import type { Dither, GifSettings, PaletteMode } from './gif';

/** Frames per second offered. 50 is the most a GIF can show: browsers treat shorter delays as 1/10 s. */
export const FRAME_RATES = [5, 8, 10, 12, 15, 20, 25, 30, 50] as const;
export const MAX_FPS = 50;

/** Widths offered, in pixels; only the ones smaller than the video are shown. */
export const WIDTHS = [120, 160, 240, 320, 400, 480, 640, 800, 960, 1280] as const;
/** The widest GIF this tool makes: bigger ones are slow to make and too large to share. */
export const MAX_WIDTH = 1920;

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export type LoopId = 'forever' | 'once' | '2' | '3' | '5';
export const LOOPS: Record<LoopId, string> = {
	forever: 'Loop forever',
	once: 'Play once',
	'2': 'Play twice',
	'3': 'Play 3 times',
	'5': 'Play 5 times',
};

export const DITHERS: Record<Dither, string> = {
	ordered: 'Pattern (smooth, compresses well)',
	'floyd-steinberg': 'Diffusion (finest, largest file)',
	none: 'None (smallest, shows bands)',
};

export const COLOR_COUNTS = [256, 128, 64, 32, 16, 8] as const;

export const PALETTES: Record<PaletteMode, string> = {
	global: 'One palette for the whole GIF',
	'per-frame': 'A palette for each frame',
};

/** Limits that keep the work and the file within what a browser handles comfortably. */
export const MAX_FRAMES = 1500;
export const MAX_TOTAL_PIXELS = 600_000_000;
/** Above this estimate the tool warns that the GIF will be large. */
export const LARGE_BYTES = 15 * 1024 * 1024;
/** The longest selection a new file starts with, in seconds. */
export const DEFAULT_LENGTH = 5;

export interface GifOptions {
	range: TimeRange;
	fps: number;
	/** Output width in pixels; 0 keeps the video's width. */
	width: number;
	/** Playback speed: 2 plays the clip twice as fast. */
	speed: number;
	loop: LoopId;
	dither: Dither;
	colors: number;
	palette: PaletteMode;
	optimize: boolean;
}

export interface Size {
	width: number;
	height: number;
}

/** The NETSCAPE loop count gifenc takes: 0 loops forever, -1 plays once, n plays n + 1 times. */
export function repeatValue(loop: LoopId): number {
	if (loop === 'forever') return 0;
	if (loop === 'once') return -1;
	return Number(loop) - 1;
}

/** The GIF's size for a chosen width (0 = the video's own), keeping the shape and never enlarging. */
export function gifSize(source: Size, width: number): Size {
	const limit = Math.min(source.width, MAX_WIDTH);
	const w = Math.max(1, Math.round(width > 0 ? Math.min(width, limit) : limit));
	const h = Math.max(1, Math.round((w * source.height) / source.width));
	return { width: w, height: h };
}

/** The width choices for a video: the standard widths below its own, then its own (capped). */
export function widthChoices(source: Size): { value: number; label: string }[] {
	const own = gifSize(source, 0);
	const choices = WIDTHS.filter((w) => w < own.width).map((w) => {
		const size = gifSize(source, w);
		return { value: w, label: `${size.width} × ${size.height}` };
	});
	const label =
		own.width < source.width
			? `${own.width} × ${own.height} (largest)`
			: `${own.width} × ${own.height} (original)`;
	return [...choices, { value: 0, label }];
}

/** The default width: 480 pixels, or the video's own when it is smaller. */
export function defaultWidth(source: Size): number {
	return source.width > 480 ? 480 : 0;
}

export interface FrameSchedule {
	/** Where each frame is taken from the video, in seconds. */
	times: number[];
	/** How long each frame is shown, in hundredths of a second. */
	delays: number[];
	/** How long the GIF plays, in seconds (once through). */
	duration: number;
}

/**
 * Which frames to take and how long to show each. The GIF runs at `fps`; at speed 2 each GIF
 * frame moves twice as far through the video. GIF delays are whole hundredths of a second, so
 * they are rounded cumulatively: at 30 fps they go 3, 4, 3, 3, 4, 3… and never drift.
 */
export function frameSchedule(range: TimeRange, fps: number, speed: number): FrameSchedule {
	const length = range.end - range.start;
	if (!(length > 0) || !(fps > 0) || !(speed > 0)) return { times: [], delays: [], duration: 0 };
	const rate = Math.min(fps, MAX_FPS);
	const played = length / speed;
	const count = Math.max(1, Math.round(played * rate));
	const times: number[] = [];
	const delays: number[] = [];
	const at = (k: number) => Math.round((k * 100) / rate);
	for (let k = 0; k < count; k++) {
		times.push(range.start + (k * speed) / rate);
		delays.push(at(k + 1) - at(k));
	}
	return { times, delays, duration: at(count) / 100 };
}

/** Frames spread over the schedule to build one palette from, `count` at most. */
export function sampleIndices(frames: number, count: number): number[] {
	if (frames <= 0 || count <= 0) return [];
	if (frames <= count) return Array.from({ length: frames }, (_, i) => i);
	return Array.from({ length: count }, (_, i) =>
		Math.min(frames - 1, Math.floor(((i + 0.5) * frames) / count)),
	);
}

/**
 * Rough output size in bytes. GIF stores palette indices compressed with LZW, so the size
 * mostly follows pixels × frames; more colours and dithering noise compress worse, and storing
 * only what changes saves a good share on typical footage. Calibrated on panning, grainy and
 * fractal test clips; flat graphics and screen recordings come out far smaller.
 */
export function estimateGifBytes(
	size: Size,
	frames: number,
	options: Pick<GifOptions, 'colors' | 'dither' | 'palette' | 'optimize'>,
): number {
	if (frames <= 0) return 0;
	const pixels = size.width * size.height;
	const depth = Math.log2(Math.max(2, Math.min(256, options.colors)));
	const dither = { none: 0.5, ordered: 0.58, 'floyd-steinberg': 0.68 }[options.dither];
	const bitsPerPixel = 8 * (depth / 8) ** 1.5 * dither;
	const frameBytes = (pixels * bitsPerPixel) / 8;
	// The first frame is whole; later ones keep fewer pixels when only changes are stored, though
	// diffusion dithering's noise changes from frame to frame and spoils some of that.
	const optimized = options.optimize && options.palette === 'global';
	const later = optimized ? (options.dither === 'floyd-steinberg' ? 0.75 : 0.6) : 1;
	const table = 3 * 2 ** Math.ceil(depth);
	const palettes = options.palette === 'per-frame' ? frames * table : table;
	return Math.round(frameBytes * (1 + (frames - 1) * later) + palettes + frames * 20 + 800);
}

/** Pairs of neighbouring frames (indices into the schedule) spread over it, to measure. */
export function measurePairs(frames: number, count = 3): [number, number][] {
	if (frames < 2) return [];
	return [...new Set(sampleIndices(frames - 1, count))].map((i) => [i, i + 1]);
}

/**
 * The size from measured frames (see measureFrames in ./gif): one first frame, then the
 * average later frame for the rest, plus a little for the file's own blocks.
 */
export function measuredEstimate(measured: { first: number; next: number }, frames: number): number {
	if (frames <= 0) return 0;
	return Math.round(measured.first + (frames - 1) * measured.next);
}

export interface Check {
	/** Why the GIF can't be made with these options, or null. */
	error: string | null;
	warnings: string[];
}

/** Check the options against the limits, before any work starts. */
export function checkOptions(options: GifOptions, size: Size, frames: number, estimate: number): Check {
	const warnings: string[] = [];
	if (!(options.range.end > options.range.start))
		return { error: 'Select part of the video first.', warnings };
	if (!(options.fps > 0 && options.fps <= MAX_FPS))
		return { error: `Choose a frame rate from 1 to ${MAX_FPS}.`, warnings };
	if (!(options.speed >= 0.1 && options.speed <= 10))
		return { error: 'Choose a speed from 0.1 to 10 times.', warnings };
	if (!(options.colors >= 2 && options.colors <= 256)) return { error: 'Choose 2 to 256 colours.', warnings };
	if (frames > MAX_FRAMES) {
		return {
			error: `That would be ${frames} frames, and the limit is ${MAX_FRAMES}. Select a shorter part, lower the frame rate or raise the speed.`,
			warnings,
		};
	}
	if (frames * size.width * size.height > MAX_TOTAL_PIXELS) {
		return {
			error: `That's too much to fit in a GIF here (${frames} frames of ${size.width} × ${size.height}). Make it narrower, shorter or lower the frame rate.`,
			warnings,
		};
	}
	if (estimate > LARGE_BYTES) {
		warnings.push(
			'This GIF will be large. A smaller width, a lower frame rate or fewer colours make it much smaller.',
		);
	}
	if (options.optimize && options.palette === 'per-frame') {
		warnings.push(
			'Storing only changes needs one palette for the whole GIF, so it is off with a palette per frame.',
		);
	}
	if (options.optimize && options.dither === 'floyd-steinberg') {
		warnings.push(
			'Diffusion dithering changes pixels from frame to frame, so storing only changes saves less.',
		);
	}
	return { error: null, warnings };
}

/** The encoder settings for these options. */
export function gifSettings(options: GifOptions, size: Size): GifSettings {
	return {
		width: size.width,
		height: size.height,
		colors: options.colors,
		dither: options.dither,
		palette: options.palette,
		optimize: options.optimize && options.palette === 'global',
		repeat: repeatValue(options.loop),
	};
}

/** "holiday.mp4" → "holiday.gif". */
export function outputName(fileName: string): string {
	return withExtension(fileName, 'gif');
}
