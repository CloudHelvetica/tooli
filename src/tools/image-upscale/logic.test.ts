import { describe, expect, it } from 'vitest';
import { inputSize, tiles, toPlanar, writeTile } from './logic';

describe('image-upscale', () => {
	it('covers the image with overlapping tiles', () => {
		const t = tiles(300, 130, 128, 12);
		expect(t).toHaveLength(6);
		const covered = new Uint8Array(300 * 130);
		for (const tile of t) {
			expect(tile.x).toBeLessThanOrEqual(tile.keepX);
			expect(tile.x + tile.w).toBeGreaterThanOrEqual(tile.keepX + tile.keepW);
			for (let y = tile.keepY; y < tile.keepY + tile.keepH; y++)
				for (let x = tile.keepX; x < tile.keepX + tile.keepW; x++) covered[y * 300 + x]!++;
		}
		expect(covered.every((c) => c === 1)).toBe(true);
		expect(t[1]).toMatchObject({ x: 116, w: 152, keepX: 128, keepW: 128 });
	});
	it('converts to planar floats and back with the skip connection', () => {
		// 2 × 1 image: red, blue.
		const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
		const tile = { x: 0, y: 0, w: 2, h: 1, keepX: 0, keepY: 0, keepW: 2, keepH: 1 };
		const input = toPlanar(rgba, 2, tile);
		expect([...input]).toEqual([1, 0, 0, 0, 0, 1]);
		const scale = 2;
		const residual = new Float32Array(3 * 4 * 2).fill(0.1);
		const out = new Uint8ClampedArray(4 * 2 * 4);
		writeTile(residual, input, tile, out, 4, scale);
		// Top-left output pixel: red + 0.1 on each channel (clamped).
		expect([...out.subarray(0, 3)]).toEqual([255, 26, 26]);
		// Right half comes from the blue pixel.
		expect([...out.subarray(12, 15)]).toEqual([26, 26, 255]);
	});
	it('limits the input size', () => {
		expect(inputSize(4000, 1000)).toEqual({ width: 1024, height: 256, scaled: true });
		expect(inputSize(640, 480).scaled).toBe(false);
	});
});
