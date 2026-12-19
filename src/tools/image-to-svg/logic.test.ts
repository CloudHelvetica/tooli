import { describe, expect, it } from 'vitest';
import { cleanSvg, countPaths, threshold, trace } from './logic';

function square(size: number, color: [number, number, number, number], bg: [number, number, number, number]) {
	const data = new Uint8ClampedArray(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const inside = x >= size / 4 && x < (3 * size) / 4 && y >= size / 4 && y < (3 * size) / 4;
			data.set(inside ? color : bg, (y * size + x) * 4);
		}
	return { width: size, height: size, data };
}

describe('image-to-svg', () => {
	it('thresholds', () => {
		const t = threshold(
			{ width: 2, height: 1, data: new Uint8ClampedArray([10, 10, 10, 255, 200, 200, 200, 100]) },
			128,
		);
		expect([...t.data]).toEqual([0, 0, 0, 255, 255, 255, 255, 0]);
	});
	it('traces a square in colour', () => {
		const svg = trace(square(40, [220, 30, 30, 255], [255, 255, 255, 255]), {
			style: 'logo',
			colors: 2,
			smoothing: 0,
			threshold: 128,
			removeBackground: false,
		});
		expect(svg).toMatch(/^<svg /);
		expect(svg).toContain('viewBox="0 0 40 40"');
		expect(countPaths(svg)).toBeGreaterThanOrEqual(2);
		expect(svg).not.toContain('stroke-width="0"');
	});
	it('traces black and white, dropping the white background', () => {
		const svg = trace(square(40, [0, 0, 0, 255], [255, 255, 255, 255]), {
			style: 'bw',
			colors: 2,
			smoothing: 20,
			threshold: 128,
			removeBackground: true,
		});
		expect(svg).not.toContain('rgb(255,255,255)');
		expect(svg).toContain('rgb(0,0,0)');
	});
	it('cleans paths', () => {
		expect(
			cleanSvg(
				'<svg desc="x"><path fill="rgb(1,2,3)" stroke="rgb(1,2,3)" stroke-width="0" opacity="1" d="M0 0"/><path opacity="0" d="M1 1"/></svg>',
				false,
			),
		).toBe('<svg ><path fill="rgb(1,2,3)" d="M0 0"/></svg>');
	});
});
