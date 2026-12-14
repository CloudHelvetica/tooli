import { describe, expect, it } from 'vitest';
import { clearBackground, inkBounds, pad } from './signature';

/** A width × height RGBA image, transparent except for the given opaque black pixels. */
function image(width: number, height: number, ink: [number, number][]): Uint8ClampedArray {
	const data = new Uint8ClampedArray(width * height * 4);
	for (const [x, y] of ink) data[(y * width + x) * 4 + 3] = 255;
	return data;
}

describe('inkBounds', () => {
	it('finds the box around the ink', () => {
		expect(
			inkBounds(
				image(10, 8, [
					[2, 3],
					[7, 5],
					[4, 1],
				]),
				10,
				8,
			),
		).toEqual({ x: 2, y: 1, width: 6, height: 5 });
	});

	it('returns nothing for an empty image', () => {
		expect(inkBounds(image(4, 4, []), 4, 4)).toBeUndefined();
	});

	it('pads within the image', () => {
		expect(pad({ x: 2, y: 1, width: 6, height: 5 }, 3, 10, 8)).toEqual({ x: 0, y: 0, width: 10, height: 8 });
		expect(pad({ x: 4, y: 4, width: 2, height: 2 }, 1, 20, 20)).toEqual({ x: 3, y: 3, width: 4, height: 4 });
	});
});

describe('clearBackground', () => {
	it('removes paper, keeps ink and fades the edges', () => {
		const paper = [250, 250, 245, 255];
		const ink = [20, 20, 60, 255];
		const edge = [180, 180, 180, 255];
		const data = new Uint8ClampedArray([...paper, ...ink, ...edge]);
		clearBackground(data);
		expect([data[3], data[7], data[11]]).toEqual([0, 255, 128]);
	});
});
