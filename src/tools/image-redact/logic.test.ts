import { describe, expect, it } from 'vitest';
import {
	blurFactor,
	centredRect,
	clampRect,
	contains,
	hitHandle,
	History,
	moveRect,
	nudge,
	orientRect,
	orientSize,
	orientState,
	orientTransform,
	outputArea,
	outputName,
	pixelBlock,
	rectFromPoints,
	resizeRect,
	type EditState,
} from './logic';

const bounds = { width: 200, height: 100 };

describe('rectangles', () => {
	it('spans two points in any order, rounded and clamped to the image', () => {
		expect(rectFromPoints({ x: 50.4, y: 80.6 }, { x: 10, y: 20 }, bounds)).toEqual({
			x: 10,
			y: 20,
			w: 40,
			h: 61,
		});
		expect(rectFromPoints({ x: -20, y: -5 }, { x: 250, y: 300 }, bounds)).toEqual({
			x: 0,
			y: 0,
			w: 200,
			h: 100,
		});
	});

	it('clamps and moves without leaving the image', () => {
		expect(clampRect({ x: 190, y: -5, w: 30, h: 0 }, bounds)).toEqual({ x: 170, y: 0, w: 30, h: 1 });
		expect(clampRect({ x: 0, y: 0, w: 500, h: 500 }, bounds)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
		expect(moveRect({ x: 10, y: 10, w: 20, h: 20 }, 500, -500, bounds)).toEqual({
			x: 180,
			y: 0,
			w: 20,
			h: 20,
		});
	});

	it('tests containment with a margin', () => {
		const r = { x: 10, y: 10, w: 20, h: 20 };
		expect(contains(r, { x: 30, y: 30 })).toBe(true);
		expect(contains(r, { x: 33, y: 20 })).toBe(false);
		expect(contains(r, { x: 33, y: 20 }, 4)).toBe(true);
	});
});

describe('handles', () => {
	const r = { x: 50, y: 20, w: 100, h: 60 };

	it('finds corners before edges, within the tolerance', () => {
		expect(hitHandle(r, { x: 52, y: 21 }, 5)).toBe('nw');
		expect(hitHandle(r, { x: 148, y: 79 }, 5)).toBe('se');
		expect(hitHandle(r, { x: 100, y: 18 }, 5)).toBe('n');
		expect(hitHandle(r, { x: 153, y: 50 }, 5)).toBe('e');
		expect(hitHandle(r, { x: 100, y: 50 }, 5)).toBeNull();
		expect(hitHandle(r, { x: 0, y: 0 }, 5)).toBeNull();
	});

	it('resizes from a corner or an edge, flipping when dragged past the other side', () => {
		expect(resizeRect(r, 'se', { x: 170, y: 90 }, bounds)).toEqual({ x: 50, y: 20, w: 120, h: 70 });
		expect(resizeRect(r, 'n', { x: 0, y: 10 }, bounds)).toEqual({ x: 50, y: 10, w: 100, h: 70 });
		expect(resizeRect(r, 'w', { x: 180, y: 0 }, bounds)).toEqual({ x: 150, y: 20, w: 30, h: 60 });
		expect(resizeRect(r, 'e', { x: 50, y: 0 }, bounds)).toMatchObject({ x: 50, w: 1 });
	});
});

describe('nudge', () => {
	const r = { x: 10, y: 10, w: 20, h: 20 };
	const plain = { shift: false, alt: false };

	it('moves with arrows, 10 px with Shift', () => {
		expect(nudge(r, 'ArrowRight', plain, bounds)).toEqual({ x: 11, y: 10, w: 20, h: 20 });
		expect(nudge(r, 'ArrowUp', { shift: true, alt: false }, bounds)).toEqual({ x: 10, y: 0, w: 20, h: 20 });
	});

	it('resizes with Alt, never below 1 px', () => {
		expect(nudge(r, 'ArrowDown', { shift: true, alt: true }, bounds)).toEqual({ x: 10, y: 10, w: 20, h: 30 });
		expect(nudge({ ...r, w: 1 }, 'ArrowLeft', { shift: false, alt: true }, bounds)).toMatchObject({ w: 1 });
	});

	it('ignores other keys', () => {
		expect(nudge(r, 'a', plain, bounds)).toBeNull();
	});
});

describe('sizes and names', () => {
	it('centres a starting area in the visible part', () => {
		expect(centredRect({ x: 0, y: 0, w: 200, h: 100 })).toEqual({ x: 50, y: 38, w: 100, h: 25 });
		expect(centredRect({ x: 20, y: 10, w: 40, h: 40 })).toEqual({ x: 30, y: 25, w: 20, h: 10 });
	});

	it('scales effect strength with the image, with a floor', () => {
		expect(pixelBlock({ width: 200, height: 100 })).toBe(8);
		expect(pixelBlock({ width: 4000, height: 3000 })).toBe(50);
		expect(blurFactor({ width: 4000, height: 3000 })).toBe(100);
	});

	it('saves the crop, or the whole image', () => {
		expect(outputArea({ crop: null, regions: [] }, bounds)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
		const crop = { x: 5, y: 5, w: 10, h: 10 };
		expect(outputArea({ crop, regions: [] }, bounds)).toBe(crop);
	});

	it('names the output', () => {
		expect(outputName('Screenshot 2026-01-01.png', 'png')).toBe('Screenshot 2026-01-01-redacted.png');
		expect(outputName('photo.HEIC', 'jpeg')).toBe('photo-redacted.jpg');
		expect(outputName('', 'webp')).toBe('image-redacted.webp');
	});
});

describe('History', () => {
	it('undoes and redoes, and forgets the redo branch on a new edit', () => {
		const h = new History(0);
		expect(h.canUndo).toBe(false);
		h.push(1);
		h.push(2);
		expect(h.undo()).toBe(1);
		expect(h.undo()).toBe(0);
		expect(h.undo()).toBeUndefined();
		expect(h.current).toBe(0);
		expect(h.redo()).toBe(1);
		h.push(5);
		expect(h.canRedo).toBe(false);
		expect(h.current).toBe(5);
		expect(h.undo()).toBe(1);
	});
});

describe('orientation', () => {
	const size = { width: 100, height: 50 };
	const r = { x: 10, y: 5, w: 20, h: 8 };
	const apply = (t: number[], x: number, y: number) => [
		t[0]! * x + t[2]! * y + t[4]!,
		t[1]! * x + t[3]! * y + t[5]!,
	];
	for (const op of ['left', 'right', 'flip-h', 'flip-v'] as const) {
		it(`moves rectangles with the pixels (${op})`, () => {
			const moved = orientRect(r, size, op);
			const t = orientTransform(size, op);
			// The rectangle's corners, transformed like the pixels, span the moved rectangle.
			const corners = [apply(t, r.x, r.y), apply(t, r.x + r.w, r.y + r.h)];
			expect(Math.min(corners[0]![0]!, corners[1]![0]!)).toBe(moved.x);
			expect(Math.min(corners[0]![1]!, corners[1]![1]!)).toBe(moved.y);
			expect(Math.abs(corners[0]![0]! - corners[1]![0]!)).toBe(moved.w);
			expect(Math.abs(corners[0]![1]! - corners[1]![1]!)).toBe(moved.h);
			const out = orientSize(size, op);
			expect(moved.x + moved.w).toBeLessThanOrEqual(out.width);
			expect(moved.y + moved.h).toBeLessThanOrEqual(out.height);
		});
	}
	it('undoes a turn with the opposite turn, and maps history', () => {
		const right = orientRect(r, size, 'right');
		expect(orientRect(right, orientSize(size, 'right'), 'left')).toEqual(r);
		const h = new History<EditState>({ crop: r, regions: [] });
		h.push({ crop: null, regions: [{ id: 1, effect: 'box', rect: r, color: '#000' }] });
		h.map((s) => orientState(s, size, 'flip-h'));
		expect(h.current.regions[0]!.rect.x).toBe(70);
		h.undo();
		expect(h.current.crop!.x).toBe(70);
	});
});
