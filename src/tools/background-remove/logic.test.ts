import { describe, expect, it } from 'vitest';
import { adjustMask, maskBounds, maskCoverage, toMask, toModelInput } from './logic';

describe('toModelInput', () => {
	it('scales to the brightest value and normalises per channel, planar', () => {
		// 2 × 2 image: white, black, mid grey, red; alpha is ignored.
		const rgba = [255, 255, 255, 0, 0, 0, 0, 255, 128, 128, 128, 255, 255, 0, 0, 255];
		const input = toModelInput(rgba, 2);
		expect(input).toHaveLength(12);
		expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229, 5); // R of white
		expect(input[1]).toBeCloseTo(-0.485 / 0.229, 5); // R of black
		expect(input[4 + 3]).toBeCloseTo(-0.456 / 0.224, 5); // G of red
		expect(input[8 + 2]).toBeCloseTo((128 / 255 - 0.406) / 0.225, 5); // B of grey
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
