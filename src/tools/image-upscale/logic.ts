/**
 * Tiling and pixel conversion for the Real-ESRGAN upscaler. The network runs on tiles with an
 * overlap, so memory stays small and seams fall where both neighbours saw enough context. Pure.
 */

export const SCALE = 4;
/** Input tile size in pixels, and how much each tile reaches into its neighbours. */
export const TILE = 128;
export const OVERLAP = 12;
/** The largest input side: 4× gives a 4,096-pixel output. */
export const MAX_INPUT = 1024;

export interface Tile {
	/** The region to run the model on (with overlap), in input pixels. */
	x: number;
	y: number;
	w: number;
	h: number;
	/** The part of it that is kept (without the overlap), in input pixels. */
	keepX: number;
	keepY: number;
	keepW: number;
	keepH: number;
}

export function tiles(width: number, height: number, size = TILE, overlap = OVERLAP): Tile[] {
	const out: Tile[] = [];
	for (let ky = 0; ky < height; ky += size)
		for (let kx = 0; kx < width; kx += size) {
			const keepW = Math.min(size, width - kx);
			const keepH = Math.min(size, height - ky);
			const x = Math.max(0, kx - overlap);
			const y = Math.max(0, ky - overlap);
			const x2 = Math.min(width, kx + keepW + overlap);
			const y2 = Math.min(height, ky + keepH + overlap);
			out.push({ x, y, w: x2 - x, h: y2 - y, keepX: kx, keepY: ky, keepW, keepH });
		}
	return out;
}

/** RGBA rows of a region → planar RGB floats 0–1 (the model's input). */
export function toPlanar(
	rgba: Uint8ClampedArray,
	stride: number,
	t: Pick<Tile, 'x' | 'y' | 'w' | 'h'>,
): Float32Array {
	const n = t.w * t.h;
	const out = new Float32Array(n * 3);
	for (let y = 0; y < t.h; y++)
		for (let x = 0; x < t.w; x++) {
			const i = ((t.y + y) * stride + t.x + x) * 4;
			const p = y * t.w + x;
			out[p] = rgba[i]! / 255;
			out[n + p] = rgba[i + 1]! / 255;
			out[2 * n + p] = rgba[i + 2]! / 255;
		}
	return out;
}

/**
 * Write a tile's result into the output RGBA (RGB only): the model's residual plus the input
 * enlarged by nearest neighbour, for the kept part of the tile.
 */
export function writeTile(
	residual: Float32Array,
	input: Float32Array,
	t: Tile,
	out: Uint8ClampedArray,
	outStride: number,
	scale = SCALE,
): void {
	const W = t.w * scale;
	const H = t.h * scale;
	const n = W * H;
	const inN = t.w * t.h;
	const x0 = (t.keepX - t.x) * scale;
	const y0 = (t.keepY - t.y) * scale;
	for (let y = y0; y < y0 + t.keepH * scale; y++)
		for (let x = x0; x < x0 + t.keepW * scale; x++) {
			const p = y * W + x;
			const src = Math.floor(y / scale) * t.w + Math.floor(x / scale);
			const o = ((t.y * scale + y) * outStride + t.x * scale + x) * 4;
			for (let c = 0; c < 3; c++) {
				const v = residual[c * n + p]! + input[c * inN + src]!;
				out[o + c] = Math.round(Math.min(1, Math.max(0, v)) * 255);
			}
		}
	void H;
}

/** Input size to use so the output stays within MAX_INPUT × SCALE per side. */
export function inputSize(width: number, height: number): { width: number; height: number; scaled: boolean } {
	const s = Math.min(1, MAX_INPUT / Math.max(width, height));
	return {
		width: Math.max(1, Math.round(width * s)),
		height: Math.max(1, Math.round(height * s)),
		scaled: s < 1,
	};
}
