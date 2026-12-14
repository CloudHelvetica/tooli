/**
 * GIF encoding for Video to GIF: palettes (one for the whole animation or one per frame),
 * dithering (ordered or Floyd–Steinberg), and skipping what doesn't change between frames.
 * gifenc (MIT) quantizes colours and writes the file. Pure: runs in the page's worker and in Node.
 */
import { GIFEncoder, quantize, type Palette } from 'gifenc';

export type Dither = 'none' | 'ordered' | 'floyd-steinberg';
export type PaletteMode = 'global' | 'per-frame';

export interface GifSettings {
	width: number;
	height: number;
	/** Colours per palette, 2–256 (one is kept for transparency when optimising). */
	colors: number;
	dither: Dither;
	palette: PaletteMode;
	/**
	 * Only store the pixels that change from one frame to the next, and merge frames that don't
	 * change at all into the one before. Needs the global palette.
	 */
	optimize: boolean;
	/** The NETSCAPE loop count: 0 loops forever, -1 plays once, n plays n + 1 times. */
	repeat: number;
}

/** The longest delay one GIF frame can hold, in hundredths of a second. */
const MAX_DELAY = 0xffff;

/** The 8 × 8 Bayer matrix, for ordered dithering. */
const BAYER = [
	0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20,
	62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37,
	63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64 - 0.5);

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Finds the nearest palette colour for any RGB value, caching answers in 5-6-5 bit bins. */
export class PaletteMap {
	readonly palette: Palette;
	readonly #r: Int32Array;
	readonly #g: Int32Array;
	readonly #b: Int32Array;
	readonly #cache = new Int16Array(1 << 16).fill(-1);

	constructor(palette: Palette) {
		if (!palette.length || palette.length > 256) throw new Error('A GIF palette has 1 to 256 colours.');
		this.palette = palette;
		this.#r = Int32Array.from(palette, (c) => c[0]);
		this.#g = Int32Array.from(palette, (c) => c[1]);
		this.#b = Int32Array.from(palette, (c) => c[2]);
	}

	get size(): number {
		return this.palette.length;
	}

	/** Index of the palette colour closest to (r, g, b). */
	nearest(r: number, g: number, b: number): number {
		const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
		let index = this.#cache[key]!;
		if (index < 0) {
			// Search from the middle of the bin, so every colour in it gets the same answer.
			const cr = (r & 0xf8) | 4;
			const cg = (g & 0xfc) | 2;
			const cb = (b & 0xf8) | 4;
			let best = Infinity;
			index = 0;
			for (let i = 0; i < this.#r.length; i++) {
				const dr = this.#r[i]! - cr;
				const dg = this.#g[i]! - cg;
				const db = this.#b[i]! - cb;
				// Weighted for the eye's sensitivity to green, then red.
				const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
				if (d < best) {
					best = d;
					index = i;
				}
			}
			this.#cache[key] = index;
		}
		return index;
	}
}

/** Quantize pixels (one or more frames' RGBA) to at most `colors` colours. */
export function buildPalette(frames: readonly (Uint8Array | Uint8ClampedArray)[], colors: number): Palette {
	const total = frames.reduce((n, f) => n + f.length, 0);
	const all = new Uint8Array(total);
	let offset = 0;
	for (const frame of frames) {
		all.set(frame, offset);
		offset += frame.length;
	}
	// 4 bits a channel for the colour histogram: as good as 5-6-5 on video frames in tests, and
	// 40 to 100 times faster on colourful ones (seconds per frame otherwise).
	const palette = quantize(all, Math.max(2, Math.min(256, colors)), { format: 'rgb444' });
	return palette.map((c) => [c[0], c[1], c[2]]);
}

/**
 * How strongly ordered dithering nudges colours: a little under the typical gap between palette
 * colours, so areas between two colours mix them while colours in the palette stay flat.
 */
export function ditherSpread(colors: number): number {
	return (0.5 * 255) / Math.cbrt(Math.max(2, colors));
}

/** Map RGBA pixels to palette indices, with the chosen dithering. */
export function indexPixels(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	map: PaletteMap,
	dither: Dither,
): Uint8Array {
	const out = new Uint8Array(width * height);
	if (dither === 'none') {
		for (let i = 0, p = 0; i < out.length; i++, p += 4)
			out[i] = map.nearest(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
		return out;
	}
	if (dither === 'ordered') {
		const spread = ditherSpread(map.size);
		for (let y = 0; y < height; y++) {
			const row = (y & 7) * 8;
			for (let x = 0; x < width; x++) {
				const i = y * width + x;
				const p = i * 4;
				const o = BAYER[row + (x & 7)]! * spread;
				out[i] = map.nearest(
					clampByte(rgba[p]! + o) | 0,
					clampByte(rgba[p + 1]! + o) | 0,
					clampByte(rgba[p + 2]! + o) | 0,
				);
			}
		}
		return out;
	}
	// Floyd–Steinberg error diffusion, alternating direction each row to avoid streaks.
	const stride = (width + 2) * 3;
	let current = new Float32Array(stride);
	let next = new Float32Array(stride);
	const { palette } = map;
	for (let y = 0; y < height; y++) {
		const reverse = (y & 1) === 1;
		next.fill(0);
		for (let step = 0; step < width; step++) {
			const x = reverse ? width - 1 - step : step;
			const i = y * width + x;
			const p = i * 4;
			const e = (x + 1) * 3;
			const r = clampByte(rgba[p]! + current[e]!);
			const g = clampByte(rgba[p + 1]! + current[e + 1]!);
			const b = clampByte(rgba[p + 2]! + current[e + 2]!);
			const index = map.nearest(r | 0, g | 0, b | 0);
			out[i] = index;
			const c = palette[index]!;
			const er = r - c[0];
			const eg = g - c[1];
			const eb = b - c[2];
			const ahead = reverse ? -3 : 3;
			// 7/16 to the next pixel, 3/16 below-behind, 5/16 below, 1/16 below-ahead.
			current[e + ahead] += er * 0.4375;
			current[e + ahead + 1] += eg * 0.4375;
			current[e + ahead + 2] += eb * 0.4375;
			next[e - ahead] += er * 0.1875;
			next[e - ahead + 1] += eg * 0.1875;
			next[e - ahead + 2] += eb * 0.1875;
			next[e] += er * 0.3125;
			next[e + 1] += eg * 0.3125;
			next[e + 2] += eb * 0.3125;
			next[e + ahead] += er * 0.0625;
			next[e + ahead + 1] += eg * 0.0625;
			next[e + ahead + 2] += eb * 0.0625;
		}
		[current, next] = [next, current];
	}
	return out;
}

interface Pending {
	index: Uint8Array;
	delay: number;
	palette?: Palette;
	transparent: boolean;
	transparentIndex: number;
}

/**
 * Builds an animated GIF frame by frame. For the global palette, pass a few frames to
 * `addSample` first (spread over the clip); otherwise the first frame sets the palette.
 */
export class GifBuilder {
	readonly settings: GifSettings;
	readonly #encoder = GIFEncoder({ initialCapacity: 1 << 16 });
	readonly #samples: Uint8Array[] = [];
	#sampled = 0;
	#global: PaletteMap | null = null;
	#previous: Uint8Array | null = null;
	#pending: Pending | null = null;
	#written = 0;
	/** Frames written to the file (after merging frames that don't change). */
	framesWritten = 0;

	constructor(settings: GifSettings) {
		const { width, height, colors } = settings;
		if (
			!Number.isInteger(width) ||
			!Number.isInteger(height) ||
			width < 1 ||
			height < 1 ||
			width > 0xffff ||
			height > 0xffff
		) {
			throw new Error('A GIF must be between 1 and 65535 pixels wide and high.');
		}
		if (!Number.isInteger(colors) || colors < 2 || colors > 256)
			throw new Error('A GIF palette has 2 to 256 colours.');
		this.settings = { ...settings, optimize: settings.optimize && settings.palette === 'global' };
	}

	/** Bytes written so far. */
	get size(): number {
		return this.#encoder.bytesView().length;
	}

	/** Remember a frame's colours for the global palette (about 1.5 million pixels are kept in all). */
	addSample(rgba: Uint8Array | Uint8ClampedArray): void {
		if (this.settings.palette !== 'global' || this.#global) return;
		const pixels = rgba.length / 4;
		const step = Math.max(1, Math.ceil(pixels / 200_000));
		const kept = new Uint8Array(Math.ceil(pixels / step) * 4);
		for (let i = 0, o = 0; i < pixels; i += step, o += 4) kept.set(rgba.subarray(i * 4, i * 4 + 4), o);
		if (this.#sampled + kept.length > 1_500_000 * 4) return;
		this.#samples.push(kept);
		this.#sampled += kept.length;
	}

	/** Add a frame of RGBA pixels (width × height × 4) shown for `delay` hundredths of a second. */
	addFrame(rgba: Uint8Array | Uint8ClampedArray, delay: number): void {
		const { width, height, colors, dither, palette, optimize } = this.settings;
		if (rgba.length !== width * height * 4) throw new Error(`Expected ${width} × ${height} pixels.`);
		let map: PaletteMap;
		let framePalette: Palette | undefined;
		if (palette === 'global') {
			if (!this.#global) {
				const sampled = this.#samples.length ? this.#samples : [rgba];
				this.#global = new PaletteMap(buildPalette(sampled, optimize ? colors - 1 : colors));
				this.#samples.length = 0;
			}
			map = this.#global;
		} else {
			map = new PaletteMap(buildPalette([rgba], colors));
			framePalette = map.palette;
		}
		const index = indexPixels(rgba, width, height, map, dither);
		const previous = this.#previous;
		this.#previous = index;

		if (optimize && previous && this.#pending) {
			let changed = false;
			const transparentIndex = map.size;
			const diff = new Uint8Array(index.length);
			for (let i = 0; i < index.length; i++) {
				if (index[i] === previous[i]) diff[i] = transparentIndex;
				else {
					diff[i] = index[i]!;
					changed = true;
				}
			}
			if (!changed && this.#pending.delay + delay <= MAX_DELAY) {
				// Nothing moved: show the last frame for longer instead.
				this.#pending.delay += delay;
				return;
			}
			this.#flush();
			this.#pending = { index: diff, delay, transparent: true, transparentIndex };
			return;
		}
		this.#flush();
		this.#pending = { index, delay, palette: framePalette, transparent: false, transparentIndex: 0 };
	}

	#flush(): void {
		const pending = this.#pending;
		if (!pending) return;
		this.#pending = null;
		const first = this.#written === 0;
		let palette = pending.palette;
		if (first && this.settings.palette === 'global') {
			palette = this.#global!.palette;
			// Room for the transparent colour later frames use.
			if (this.settings.optimize) palette = [...palette, [0, 0, 0]];
		}
		this.#encoder.writeFrame(pending.index, this.settings.width, this.settings.height, {
			palette,
			delay: Math.max(0, Math.min(MAX_DELAY, Math.round(pending.delay))) * 10,
			repeat: this.settings.repeat,
			transparent: pending.transparent,
			transparentIndex: pending.transparentIndex,
			// Keep each frame in place so the next one only needs to draw what changed.
			dispose: this.settings.optimize ? 1 : -1,
		});
		this.#written++;
		this.framesWritten = this.#written;
	}

	/** Finish the file and return its bytes. */
	finish(): Uint8Array {
		this.#flush();
		if (!this.#written) throw new Error('There are no frames to make a GIF from.');
		this.#encoder.finish();
		return this.#encoder.bytes();
	}
}

/**
 * Measure what frames of this video cost with these settings: encode each pair of neighbouring
 * frames, alone and together. Returns the average bytes for a first frame and for each later
 * one, for estimating the whole GIF's size from the real content.
 */
export function measureFrames(
	settings: GifSettings,
	pairs: readonly [Uint8Array | Uint8ClampedArray, Uint8Array | Uint8ClampedArray][],
): { first: number; next: number } {
	if (!pairs.length) throw new Error('There are no frames to measure.');
	let first = 0;
	let next = 0;
	for (const [a, b] of pairs) {
		const encode = (frames: (Uint8Array | Uint8ClampedArray)[]) => {
			const builder = new GifBuilder(settings);
			builder.addSample(a);
			builder.addSample(b);
			for (const frame of frames) builder.addFrame(frame, 10);
			return builder.finish().length;
		};
		const one = encode([a]);
		first += one;
		next += Math.max(0, encode([a, b]) - one);
	}
	return { first: first / pairs.length, next: next / pairs.length };
}
