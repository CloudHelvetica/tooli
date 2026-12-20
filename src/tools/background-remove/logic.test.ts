import { describe, expect, it } from 'vitest';
import {
	adjustMask,
	applyRefinement,
	boxBlur,
	edgeCurve,
	maskBounds,
	maskCoverage,
	prepareRefinement,
	toMask,
	toModelInput,
} from './logic';

describe('toModelInput', () => {
	it('scales to the brightest value and centres on 0, planar', () => {
		// 2 × 2 image: white, black, mid grey, red; alpha is ignored.
		const rgba = [255, 255, 255, 0, 0, 0, 0, 255, 128, 128, 128, 255, 255, 0, 0, 255];
		const input = toModelInput(rgba, 2);
		expect(input).toHaveLength(12);
		expect(input[0]).toBeCloseTo(0.5, 5); // R of white
		expect(input[1]).toBeCloseTo(-0.5, 5); // R of black
		expect(input[4 + 3]).toBeCloseTo(-0.5, 5); // G of red
		expect(input[8 + 2]).toBeCloseTo(128 / 255 - 0.5, 5); // B of grey
	});
	it('rejects the wrong size', () => {
		expect(() => toModelInput([0, 0, 0, 0], 2)).toThrow(/Expected 16/);
	});
});

describe('toMask', () => {
	it('stretches predictions to 0–255', () => {
		expect([...toMask([0, 0.5, 1])]).toEqual([0, 128, 255]);
		expect([...toMask([0.5, 0.5])]).toEqual([0, 0]);
	});
});

describe('boxBlur', () => {
	it('averages over the neighbourhood inside the image', () => {
		const src = Float32Array.from([0, 0, 9, 0, 0]);
		expect([...boxBlur(src, 5, 1, 1)]).toEqual([0, 3, 3, 3, 0]);
		// At the edge only the pixels inside count.
		expect([...boxBlur(Float32Array.from([3, 0, 0]), 3, 1, 1)]).toEqual([1.5, 1, 0]);
		const square = boxBlur(Float32Array.from([4, 0, 0, 0]), 2, 2, 1);
		expect([...square]).toEqual([1, 1, 1, 1]);
	});
});

describe('refinement', () => {
	// 8 × 8 at the model's size: a red subject on the left half, a blue background on the right,
	// with a column of pixels between them that are half and half (purple).
	const size = 8;
	const small = new Uint8ClampedArray(size * size * 4);
	const alpha = new Float32Array(size * size);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const i = y * size + x;
			const a = x < 4 ? 1 : x === 4 ? 0.5 : 0;
			alpha[i] = a;
			small.set([Math.round(255 * a), 0, Math.round(255 * (1 - a)), 255], i * 4);
		}

	it('enlarges the alpha and takes the background out of the edge colour', () => {
		const ref = prepareRefinement(small, alpha, size, [2, 1]);
		// Full size: the same picture, twice as large.
		const width = 16;
		const height = 16;
		const full = new Uint8ClampedArray(width * height * 4);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++)
				full.set(
					small.subarray(((y >> 1) * size + (x >> 1)) * 4, ((y >> 1) * size + (x >> 1)) * 4 + 4),
					(y * width + x) * 4,
				);
		applyRefinement(full, width, height, ref);
		const at = (x: number, y: number) => [...full.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
		expect(at(2, 5)).toEqual([255, 0, 0, 255]); // inside, untouched
		expect(at(14, 5)[3]).toBe(0); // background, cut away
		const edge = at(9, 5);
		expect(edge[3]).toBeGreaterThan(60);
		expect(edge[3]).toBeLessThan(200);
		// The purple edge pixel is now mostly the subject's red.
		expect(edge[0]).toBeGreaterThan(200);
		expect(edge[2]).toBeLessThan(60);
	});
});

describe('adjustMask', () => {
	const ramp = Uint8ClampedArray.from([0, 64, 128, 192, 255]);
	it('leaves the mask alone at 0', () => {
		expect(adjustMask(ramp, 0)).toBe(ramp);
	});
	it('keeps the ends and pushes the middle out when sharpening', () => {
		const hard = adjustMask(ramp, 1);
		expect(hard[0]).toBe(0);
		expect(hard[4]).toBe(255);
		expect(hard[1]).toBeLessThan(10);
		expect(hard[3]).toBeGreaterThan(245);
	});
	it('is the same as its curve', () => {
		expect([...adjustMask(ramp, 0.5)]).toEqual([...ramp].map((v) => edgeCurve(0.5)[v]));
		expect(edgeCurve(0)[77]).toBe(77);
	});
	it('keeps faint areas when softening', () => {
		const soft = adjustMask(ramp, -1);
		expect(soft[1]).toBeGreaterThan(64);
		expect(soft[4]).toBe(255);
	});
});

describe('mask measurements', () => {
	it('measures coverage and bounds', () => {
		// 3 × 3 with a kept pixel in the middle and a half-kept one at the right.
		const mask = [0, 0, 0, 0, 255, 128, 0, 0, 0];
		expect(maskCoverage(mask)).toBeCloseTo((255 + 128) / (9 * 255), 5);
		expect(maskBounds(mask, 3, 3)).toEqual({ x: 1, y: 1, width: 2, height: 1 });
		expect(maskBounds([0, 0, 0, 0], 2, 2)).toBeNull();
	});
});
