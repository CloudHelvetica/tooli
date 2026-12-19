/** Pure helpers for the crop & redact editor: rectangle geometry, history and names. */
import { withExtension, withSuffix } from '~/lib/file-utils';
import { FORMATS, type OutputFormat } from '~/lib/image-encode';

export interface Point {
	x: number;
	y: number;
}

/** A rectangle in image pixels. Width and height are always positive. */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface Size {
	width: number;
	height: number;
}

export type Effect = 'box' | 'pixelate' | 'blur';
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface Region {
	id: number;
	effect: Effect;
	rect: Rect;
	/** Fill colour for boxes. */
	color: string;
}

export interface EditState {
	crop: Rect | null;
	regions: Region[];
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The rectangle spanned by two points, rounded to whole pixels and kept inside the image. */
export function rectFromPoints(a: Point, b: Point, bounds: Size): Rect {
	const x1 = clamp(Math.round(Math.min(a.x, b.x)), 0, bounds.width);
	const y1 = clamp(Math.round(Math.min(a.y, b.y)), 0, bounds.height);
	const x2 = clamp(Math.round(Math.max(a.x, b.x)), 0, bounds.width);
	const y2 = clamp(Math.round(Math.max(a.y, b.y)), 0, bounds.height);
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Fit a rectangle inside the image, keeping at least 1 × 1 px. */
export function clampRect(rect: Rect, bounds: Size): Rect {
	const w = clamp(Math.round(rect.w), 1, bounds.width);
	const h = clamp(Math.round(rect.h), 1, bounds.height);
	return {
		x: clamp(Math.round(rect.x), 0, bounds.width - w),
		y: clamp(Math.round(rect.y), 0, bounds.height - h),
		w,
		h,
	};
}

/** Move without leaving the image (the rectangle keeps its size). */
export function moveRect(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
	return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, bounds);
}

export function contains(rect: Rect, p: Point, margin = 0): boolean {
	return (
		p.x >= rect.x - margin &&
		p.x <= rect.x + rect.w + margin &&
		p.y >= rect.y - margin &&
		p.y <= rect.y + rect.h + margin
	);
}

/** The resize handle under `p` (corners win over edges), within `tolerance` image pixels. */
export function hitHandle(rect: Rect, p: Point, tolerance: number): Handle | null {
	if (!contains(rect, p, tolerance)) return null;
	const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
	const left = near(p.x, rect.x);
	const right = near(p.x, rect.x + rect.w);
	const top = near(p.y, rect.y);
	const bottom = near(p.y, rect.y + rect.h);
	if (top && left) return 'nw';
	if (top && right) return 'ne';
	if (bottom && right) return 'se';
	if (bottom && left) return 'sw';
	if (top) return 'n';
	if (bottom) return 's';
	if (left) return 'w';
	if (right) return 'e';
	return null;
}

/** Drag one edge or corner of `rect` to `p`. The opposite side stays put; edges may cross over. */
export function resizeRect(rect: Rect, handle: Handle, p: Point, bounds: Size): Rect {
	let x1 = rect.x;
	let y1 = rect.y;
	let x2 = rect.x + rect.w;
	let y2 = rect.y + rect.h;
	if (handle.includes('w')) x1 = p.x;
	if (handle.includes('e')) x2 = p.x;
	if (handle.includes('n')) y1 = p.y;
	if (handle.includes('s')) y2 = p.y;
	const out = rectFromPoints({ x: x1, y: y1 }, { x: x2, y: y2 }, bounds);
	return { ...out, w: Math.max(1, out.w), h: Math.max(1, out.h) };
}

export const CURSORS: Record<Handle, string> = {
	nw: 'nwse-resize',
	se: 'nwse-resize',
	ne: 'nesw-resize',
	sw: 'nesw-resize',
	n: 'ns-resize',
	s: 'ns-resize',
	e: 'ew-resize',
	w: 'ew-resize',
};

/**
 * Keyboard editing: arrows move the rectangle, Alt + arrows resize it (right/down grow,
 * left/up shrink). Shift makes steps of 10 px. Returns null for other keys.
 */
export function nudge(
	rect: Rect,
	key: string,
	options: { shift: boolean; alt: boolean },
	bounds: Size,
): Rect | null {
	const step = options.shift ? 10 : 1;
	const delta: Record<string, [number, number]> = {
		ArrowLeft: [-step, 0],
		ArrowRight: [step, 0],
		ArrowUp: [0, -step],
		ArrowDown: [0, step],
	};
	const d = delta[key];
	if (!d) return null;
	if (options.alt) return clampRect({ ...rect, w: rect.w + d[0], h: rect.h + d[1] }, bounds);
	return moveRect(rect, d[0], d[1], bounds);
}

/** A starting rectangle for keyboard users: a quarter of the visible area, centred. */
export function centredRect(area: Rect): Rect {
	const w = Math.max(1, Math.round(area.w / 2));
	const h = Math.max(1, Math.round(area.h / 4));
	return { x: Math.round(area.x + (area.w - w) / 2), y: Math.round(area.y + (area.h - h) / 2), w, h };
}

/** Pixelation block size: coarse enough that text can't be read, relative to the image. */
export function pixelBlock(size: Size): number {
	return Math.max(8, Math.round(Math.max(size.width, size.height) / 80));
}

/** How far a blurred area is shrunk before being smoothed back up. */
export function blurFactor(size: Size): number {
	return pixelBlock(size) * 2;
}

/** The area that will be saved: the crop, or the whole image. */
export function outputArea(state: EditState, size: Size): Rect {
	return state.crop ?? { x: 0, y: 0, w: size.width, h: size.height };
}

export function outputName(name: string, format: OutputFormat): string {
	return withExtension(withSuffix(name || 'image', '-redacted'), FORMATS[format].ext);
}

/** Turning or mirroring the whole image. */
export type Orientation = 'left' | 'right' | 'flip-h' | 'flip-v';

/** Where a rectangle of an image of `size` ends up after the image is turned or mirrored. */
export function orientRect(r: Rect, size: Size, op: Orientation): Rect {
	switch (op) {
		case 'right':
			return { x: size.height - r.y - r.h, y: r.x, w: r.h, h: r.w };
		case 'left':
			return { x: r.y, y: size.width - r.x - r.w, w: r.h, h: r.w };
		case 'flip-h':
			return { ...r, x: size.width - r.x - r.w };
		case 'flip-v':
			return { ...r, y: size.height - r.y - r.h };
	}
}

export function orientSize(size: Size, op: Orientation): Size {
	return op === 'left' || op === 'right' ? { width: size.height, height: size.width } : size;
}

/** An edit state with every area moved along with the image. */
export function orientState(state: EditState, size: Size, op: Orientation): EditState {
	return {
		crop: state.crop && orientRect(state.crop, size, op),
		regions: state.regions.map((region) => ({ ...region, rect: orientRect(region.rect, size, op) })),
	};
}

/**
 * The canvas transform that draws an image of `size` turned or mirrored, onto a canvas of
 * `orientSize(size, op)`: [a, b, c, d, e, f] for setTransform.
 */
export function orientTransform(
	size: Size,
	op: Orientation,
): [number, number, number, number, number, number] {
	switch (op) {
		case 'right':
			return [0, 1, -1, 0, size.height, 0];
		case 'left':
			return [0, -1, 1, 0, 0, size.width];
		case 'flip-h':
			return [-1, 0, 0, 1, size.width, 0];
		case 'flip-v':
			return [1, 0, 0, -1, 0, size.height];
	}
}

/** Undo/redo over immutable snapshots. */
export class History<T> {
	private past: T[] = [];
	private future: T[] = [];
	constructor(public current: T) {}

	/** Record a new state (dropping anything that was undone). */
	push(next: T): void {
		this.past.push(this.current);
		this.current = next;
		this.future = [];
	}

	undo(): T | undefined {
		const previous = this.past.pop();
		if (previous === undefined) return undefined;
		this.future.push(this.current);
		this.current = previous;
		return previous;
	}

	redo(): T | undefined {
		const next = this.future.pop();
		if (next === undefined) return undefined;
		this.past.push(this.current);
		this.current = next;
		return next;
	}

	/** Change every snapshot, past and future too (when the image they refer to changes). */
	map(fn: (state: T) => T): void {
		this.past = this.past.map(fn);
		this.future = this.future.map(fn);
		this.current = fn(this.current);
	}

	get canUndo(): boolean {
		return this.past.length > 0;
	}

	get canRedo(): boolean {
		return this.future.length > 0;
	}
}
