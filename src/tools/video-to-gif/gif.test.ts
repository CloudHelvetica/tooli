import { describe, expect, it } from 'vitest';
import { composeFrames, readGif } from '~/lib/testing/gif';
import { buildPalette, GifBuilder, indexPixels, measureFrames, PaletteMap, type GifSettings } from './gif';

type RGB = [number, number, number];

function solid(width: number, height: number, color: RGB): Uint8Array {
	const out = new Uint8Array(width * height * 4);
	for (let i = 0; i < out.length; i += 4) out.set([...color, 255], i);
	return out;
}

/** A horizontal grey ramp from black to white. */
function ramp(width: number, height: number): Uint8Array {
	const out = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const v = Math.round((x * 255) / (width - 1));
			out.set([v, v, v, 255], (y * width + x) * 4);
		}
	}
	return out;
}

const settings = (overrides: Partial<GifSettings> = {}): GifSettings => ({
	width: 16,
	height: 8,
	colors: 256,
	dither: 'none',
	palette: 'global',
	optimize: false,
	repeat: 0,
	...overrides,
});

const close = (a: ArrayLike<number>, b: ArrayLike<number>, tolerance = 8) =>
	Array.from(a).every((v, i) => Math.abs(v - b[i]!) <= tolerance);

/** Encode frames, read the file back and compose what a browser would show. */
function roundTrip(
	options: Partial<GifSettings>,
	frames: [Uint8Array, number][],
	samples: Uint8Array[] = [],
) {
	const builder = new GifBuilder(settings(options));
	for (const sample of samples) builder.addSample(sample);
	for (const [rgba, delay] of frames) builder.addFrame(rgba, delay);
	const bytes = builder.finish();
	const gif = readGif(bytes);
	return { bytes, gif, shown: composeFrames(gif), builder };
}

describe('the test GIF reader', () => {
	it('reads a known 1 × 1 transparent GIF', () => {
		const bytes = Uint8Array.from(atob('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='), (c) =>
			c.charCodeAt(0),
		);
		const gif = readGif(bytes);
		expect(gif.width).toBe(1);
		expect(gif.globalPalette?.slice(0, 2)).toEqual([
			[255, 255, 255],
			[0, 0, 0],
		]);
		expect(gif.frames).toHaveLength(1);
		expect(gif.frames[0]!.transparentIndex).toBe(0);
		expect(gif.loopCount).toBeNull();
	});
});

describe('GifBuilder', () => {
	const red: RGB = [220, 30, 40];
	const green: RGB = [20, 200, 60];
	const blue: RGB = [30, 60, 210];

	it('writes every frame with its delay, size and loop count', () => {
		const frames = [solid(16, 8, red), solid(16, 8, green), solid(16, 8, blue)];
		const { gif, shown, builder } = roundTrip(
			{ repeat: 0 },
			frames.map((f, i): [Uint8Array, number] => [f, [5, 7, 12][i]!]),
			frames,
		);
		expect(gif.width).toBe(16);
		expect(gif.height).toBe(8);
		expect(gif.loopCount).toBe(0);
		expect(gif.frames.map((f) => f.delay)).toEqual([5, 7, 12]);
		expect(builder.framesWritten).toBe(3);
		expect(close(shown[0]!.subarray(0, 3), red)).toBe(true);
		expect(close(shown[1]!.subarray(45, 48), green)).toBe(true);
		expect(close(shown[2]!.subarray(381, 384), blue)).toBe(true);
	});

	it('plays once without a loop block, and n + 1 times with a count of n', () => {
		const once = roundTrip({ repeat: -1 }, [[solid(16, 8, red), 10]]);
		expect(once.gif.loopCount).toBeNull();
		const thrice = roundTrip({ repeat: 2 }, [[solid(16, 8, red), 10]]);
		expect(thrice.gif.loopCount).toBe(2);
	});

	it('shares one palette built from the samples across frames', () => {
		const { gif } = roundTrip(
			{ palette: 'global' },
			[
				[solid(16, 8, red), 10],
				[solid(16, 8, blue), 10],
			],
			[solid(16, 8, red), solid(16, 8, blue)],
		);
		expect(gif.frames.every((f) => !f.hasLocalPalette)).toBe(true);
		const colors = gif.globalPalette!;
		// Blue was only in the samples, not in the first frame, yet it is in the palette.
		expect(colors.some((c) => close(c, blue))).toBe(true);
	});

	it('gives each frame its own palette when asked', () => {
		const { gif, shown } = roundTrip({ palette: 'per-frame' }, [
			[solid(16, 8, red), 10],
			[solid(16, 8, green), 10],
			[solid(16, 8, blue), 10],
		]);
		expect(gif.frames.map((f) => f.hasLocalPalette)).toEqual([false, true, true]);
		expect(close(shown[1]!.subarray(0, 3), green)).toBe(true);
		expect(close(shown[2]!.subarray(0, 3), blue)).toBe(true);
	});

	it('when optimising, merges frames that do not change into a longer one', () => {
		const { gif, builder } = roundTrip(
			{ optimize: true },
			[
				[solid(16, 8, red), 4],
				[solid(16, 8, red), 4],
				[solid(16, 8, red), 3],
				[solid(16, 8, blue), 5],
			],
			[solid(16, 8, red), solid(16, 8, blue)],
		);
		expect(builder.framesWritten).toBe(2);
		expect(gif.frames.map((f) => f.delay)).toEqual([11, 5]);
	});

	it('when optimising, stores only the pixels that change and shows the same picture', () => {
		const first = solid(16, 8, red);
		const second = solid(16, 8, red);
		// A 3 × 2 green patch moves in.
		for (const [x, y] of [
			[4, 2],
			[5, 2],
			[6, 2],
			[4, 3],
			[5, 3],
			[6, 3],
		]) {
			second.set([...green, 255], (y! * 16 + x!) * 4);
		}
		const frames: [Uint8Array, number][] = [
			[first, 10],
			[second, 10],
		];
		const plain = roundTrip({}, frames, [first, second]);
		const optimized = roundTrip({ optimize: true }, frames, [first, second]);
		const frame = optimized.gif.frames[1]!;
		expect(frame.transparentIndex).not.toBeNull();
		const opaque = frame.indices.filter((i) => i !== frame.transparentIndex).length;
		expect(opaque).toBe(6);
		expect(frame.disposal).toBe(1);
		// What a browser shows is the same either way.
		expect(close(optimized.shown[1]!, plain.shown[1]!, 0)).toBe(true);
		expect(close(optimized.shown[1]!.subarray((2 * 16 + 5) * 3, (2 * 16 + 5) * 3 + 3), green)).toBe(true);
	});

	it('keeps a colour free for transparency when optimising with 256 colours', () => {
		// 300 distinct colours, more than fit.
		const width = 30;
		const height = 10;
		const rgba = new Uint8Array(width * height * 4);
		for (let i = 0; i < width * height; i++)
			rgba.set([(i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 255], i * 4);
		const shifted = rgba.slice();
		shifted.set([255, 255, 255, 255], 0);
		const { gif } = roundTrip(
			{ width, height, optimize: true },
			[
				[rgba, 10],
				[shifted, 10],
			],
			[rgba, shifted],
		);
		const transparent = gif.frames[1]!.transparentIndex!;
		expect(gif.globalPalette!.length).toBe(256);
		// The palette uses at most 255 colours, then the transparent slot; no pixel uses that slot.
		expect(transparent).toBeGreaterThan(200);
		expect(transparent).toBeLessThanOrEqual(255);
		expect(gif.frames[0]!.indices.every((i) => i < transparent)).toBe(true);
	});

	it('refuses impossible settings and empty animations', () => {
		expect(() => new GifBuilder(settings({ width: 0 }))).toThrow(/between 1 and 65535/);
		expect(() => new GifBuilder(settings({ colors: 1 }))).toThrow(/2 to 256/);
		expect(() => new GifBuilder(settings()).finish()).toThrow('There are no frames to make a GIF from.');
		expect(() => new GifBuilder(settings()).addFrame(new Uint8Array(10), 10)).toThrow(/16 × 8/);
	});

	it('keeps very long pauses within what a frame can hold', () => {
		const { gif } = roundTrip({ optimize: true }, [
			[solid(16, 8, red), 40_000],
			[solid(16, 8, red), 40_000],
		]);
		expect(gif.frames.map((f) => f.delay)).toEqual([40_000, 40_000]);
	});
});

describe('PaletteMap', () => {
	it('finds exact and nearest colours', () => {
		const map = new PaletteMap([
			[0, 0, 0],
			[255, 255, 255],
			[255, 0, 0],
		]);
		expect(map.nearest(0, 0, 0)).toBe(0);
		expect(map.nearest(250, 250, 250)).toBe(1);
		expect(map.nearest(200, 30, 20)).toBe(2);
		expect(map.nearest(60, 60, 60)).toBe(0);
	});

	it('refuses an empty palette', () => {
		expect(() => new PaletteMap([])).toThrow();
	});
});

describe('buildPalette', () => {
	it('keeps at most the colours asked for and finds the main ones', () => {
		const palette = buildPalette([solid(8, 8, [200, 0, 0]), solid(8, 8, [0, 0, 200]), ramp(64, 4)], 16);
		expect(palette.length).toBeLessThanOrEqual(16);
		expect(palette.some((c) => close(c, [200, 0, 0]))).toBe(true);
		expect(palette.some((c) => close(c, [0, 0, 200]))).toBe(true);
	});
});

describe('indexPixels', () => {
	const width = 64;
	const height = 16;
	const greys = new PaletteMap([
		[0, 0, 0],
		[85, 85, 85],
		[170, 170, 170],
		[255, 255, 255],
	]);
	const image = ramp(width, height);

	/** Mean absolute error between the ramp and the dithered result averaged over 8 × 8 blocks. */
	function blockError(indices: Uint8Array): number {
		let total = 0;
		let blocks = 0;
		for (let by = 0; by < height; by += 8) {
			for (let bx = 0; bx < width; bx += 8) {
				let want = 0;
				let got = 0;
				for (let y = by; y < by + 8; y++) {
					for (let x = bx; x < bx + 8; x++) {
						want += image[(y * width + x) * 4]!;
						got += greys.palette[indices[y * width + x]!]![0];
					}
				}
				total += Math.abs(want - got) / 64;
				blocks++;
			}
		}
		return total / blocks;
	}

	it('without dithering, maps each pixel to its nearest colour', () => {
		const indices = indexPixels(image, width, height, greys, 'none');
		expect(indices[0]).toBe(0);
		expect(indices[width - 1]).toBe(3);
		// Every row is the same: no pattern.
		expect(Array.from(indices.subarray(0, width))).toEqual(Array.from(indices.subarray(width, 2 * width)));
	});

	it('with dithering, mixes colours so areas average out closer to the original', () => {
		const none = blockError(indexPixels(image, width, height, greys, 'none'));
		const ordered = blockError(indexPixels(image, width, height, greys, 'ordered'));
		const diffusion = blockError(indexPixels(image, width, height, greys, 'floyd-steinberg'));
		expect(ordered).toBeLessThan(none * 0.6);
		expect(diffusion).toBeLessThan(none * 0.6);
		expect(diffusion).toBeLessThan(6);
	});

	it('leaves colours that are in the palette alone, whatever the dithering', () => {
		const flat = solid(8, 8, [170, 170, 170]);
		for (const dither of ['none', 'ordered', 'floyd-steinberg'] as const) {
			expect(new Set(indexPixels(flat, 8, 8, greys, dither))).toEqual(new Set([2]));
		}
	});
});

describe('measureFrames', () => {
	const noisy = (seed: number) => {
		const out = new Uint8Array(32 * 16 * 4);
		let x = seed;
		for (let i = 0; i < out.length; i += 4) {
			x = (x * 1103515245 + 12345) & 0x7fffffff;
			out.set([x & 255, (x >> 8) & 255, (x >> 16) & 255, 255], i);
		}
		return out;
	};

	it('finds a repeated frame almost free when optimising, and a changed one costly', () => {
		const still = noisy(1);
		const s = settings({ width: 32, height: 16, optimize: true });
		const same = measureFrames(s, [[still, still]]);
		expect(same.first).toBeGreaterThan(300);
		expect(same.next).toBe(0);
		const changed = measureFrames(s, [[noisy(1), noisy(2)]]);
		expect(changed.next).toBeGreaterThan(changed.first * 0.3);
	});

	it('matches what the encoder writes for a two-frame GIF', () => {
		const s = settings({ width: 32, height: 16 });
		const a = noisy(3);
		const b = noisy(4);
		const { first, next } = measureFrames(s, [[a, b]]);
		const builder = new GifBuilder(s);
		builder.addSample(a);
		builder.addSample(b);
		builder.addFrame(a, 10);
		builder.addFrame(b, 10);
		expect(first + next).toBe(builder.finish().length);
	});

	it('needs frames', () => {
		expect(() => measureFrames(settings(), [])).toThrow();
	});
});
