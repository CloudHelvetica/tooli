import { describe, expect, it } from 'vitest';
import { coverCrop, defaultColumns, layoutCollage, type LayoutOptions } from './logic';

const base: LayoutOptions = { layout: 'row', width: 1000, gap: 0, columns: 2, cellAspect: 1 };

describe('row layout', () => {
	it('gives images one height and fills the width', () => {
		const { canvas, cells } = layoutCollage(
			[
				{ width: 400, height: 200 },
				{ width: 100, height: 100 },
			],
			{ ...base, width: 900 },
		);
		// Aspect ratios 2 and 1: at height 300 the widths are 600 and 300.
		expect(cells).toEqual([
			{ x: 0, y: 0, width: 600, height: 300 },
			{ x: 600, y: 0, width: 300, height: 300 },
		]);
		expect(canvas).toEqual({ width: 900, height: 300 });
	});
	it('adds the gap between images and around the edge', () => {
		const { canvas, cells } = layoutCollage(
			[
				{ width: 100, height: 100 },
				{ width: 100, height: 100 },
			],
			{ ...base, width: 330, gap: 10 },
		);
		expect(cells[0]).toEqual({ x: 10, y: 10, width: 150, height: 150 });
		expect(cells[1].x + cells[1].width).toBe(320);
		expect(canvas).toEqual({ width: 330, height: 170 });
	});
});

describe('column layout', () => {
	it('stacks images at one width', () => {
		const { canvas, cells } = layoutCollage(
			[
				{ width: 200, height: 100 },
				{ width: 100, height: 100 },
			],
			{ ...base, layout: 'column', width: 420, gap: 10 },
		);
		expect(cells).toEqual([
			{ x: 10, y: 10, width: 400, height: 200 },
			{ x: 10, y: 220, width: 400, height: 400 },
		]);
		expect(canvas).toEqual({ width: 420, height: 630 });
	});
});

describe('grid layout', () => {
	it('places equal cells and centres a short last row', () => {
		const sizes = Array.from({ length: 3 }, () => ({ width: 300, height: 200 }));
		const { canvas, cells, crop } = layoutCollage(sizes, {
			...base,
			layout: 'grid',
			width: 410,
			gap: 10,
			columns: 2,
			cellAspect: 1,
		});
		expect(crop).toBe(true);
		expect(cells[0]).toEqual({ x: 10, y: 10, width: 190, height: 190 });
		expect(cells[1]).toEqual({ x: 210, y: 10, width: 190, height: 190 });
		expect(cells[2]).toEqual({ x: 110, y: 210, width: 190, height: 190 });
		expect(canvas).toEqual({ width: 410, height: 410 });
	});
	it('uses the images’ average shape when no aspect is given', () => {
		const { cells } = layoutCollage([{ width: 400, height: 200 }], {
			...base,
			layout: 'grid',
			width: 400,
			cellAspect: 0,
		});
		expect(cells[0]).toEqual({ x: 0, y: 0, width: 400, height: 200 });
	});
});

describe('limits', () => {
	it('rejects empty and oversized collages', () => {
		expect(() => layoutCollage([], base)).toThrow(/at least one/);
		const tall = Array.from({ length: 50 }, () => ({ width: 100, height: 1000 }));
		expect(() => layoutCollage(tall, { ...base, layout: 'column', width: 4000 })).toThrow(/too large/);
	});
});

describe('helpers', () => {
	it('crops to cover', () => {
		expect(coverCrop({ width: 400, height: 200 }, { width: 100, height: 100 })).toEqual({
			x: 100,
			y: 0,
			width: 200,
			height: 200,
		});
		expect(coverCrop({ width: 100, height: 300 }, { width: 100, height: 100 })).toEqual({
			x: 0,
			y: 100,
			width: 100,
			height: 100,
		});
	});
	it('picks square-ish grids', () => {
		expect([1, 2, 4, 5, 9, 10].map(defaultColumns)).toEqual([1, 2, 2, 3, 3, 4]);
	});
});
