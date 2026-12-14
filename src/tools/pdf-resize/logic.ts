/**
 * Crop and resize PDF pages. Cropping sets each page's CropBox (and narrows
 * its TrimBox), so nothing is deleted and the crop can be undone later.
 * Resizing puts each page on a new sheet: its content is scaled and centred
 * with a transformation, and its annotations, links and the destinations
 * that point at it move with it. Pure: works on bytes, no DOM.
 *
 * Margins and positions are in points on the page as displayed (after its
 * /Rotate and CropBox); `toUserSpace` from ~/lib/pdf-stamp maps them to the
 * page's own coordinates.
 */
import {
	PDFArray,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRef,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
	type PDFPage,
} from 'pdf-lib';
import { loadPdf, pages } from '~/lib/pdf';
import { pageFrame, toUserSpace, toViewSpace, viewSize, type PageFrame, type Size } from '~/lib/pdf-stamp';
import { SHEETS } from '../pdf-n-up/logic';

export { SHEETS };
export type PaperId = keyof typeof SHEETS;

export const UNITS = {
	mm: { label: 'mm', points: 72 / 25.4 },
	cm: { label: 'cm', points: 72 / 2.54 },
	in: { label: 'inches', points: 72 },
	pt: { label: 'points', points: 1 },
} as const;
export type Unit = keyof typeof UNITS;

export const toPoints = (value: number, unit: Unit) => value * UNITS[unit].points;
export const fromPoints = (points: number, unit: Unit) => points / UNITS[unit].points;

/** Space to cut from each side of the page as displayed, in points. */
export interface Margins {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export const NO_MARGINS: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

export type Orientation = 'auto' | 'portrait' | 'landscape';

export interface ResizeOptions {
	/** Paper size in points, portrait (width ≤ height). */
	paper: Size;
	/** "auto" keeps each page's orientation. */
	orientation: Orientation;
	/** Space kept clear on every side of the sheet, in points. */
	margin: number;
	/** Scale smaller pages up to fill the sheet (otherwise they're only centred). */
	enlarge: boolean;
}

export interface PagePlan {
	crop?: Margins;
	resize?: ResizeOptions;
}

/** A box on the displayed page: points from its bottom-left corner. */
export interface ViewBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

type Matrix = [number, number, number, number, number, number];

const round = (n: number) => Math.round(n * 1000) / 1000;
/** Matrices need more precision: their error is multiplied across the page. */
const precise = (n: number) => Math.round(n * 1e6) / 1e6;
const MIN_SIZE = 1;

// ----- Geometry -----

/** The visible part of a page after cutting `margins`, on the displayed page. */
export function cropBox(view: Size, margins: Margins): ViewBox {
	return {
		x: margins.left,
		y: margins.bottom,
		width: view.width - margins.left - margins.right,
		height: view.height - margins.top - margins.bottom,
	};
}

/** The page frame after cropping (CropBox in user space, same rotation). */
export function croppedFrame(frame: PageFrame, margins: Margins): PageFrame {
	const box = cropBox(viewSize(frame), margins);
	const a = toUserSpace(frame, box.x, box.y);
	const b = toUserSpace(frame, box.x + box.width, box.y + box.height);
	return {
		x: Math.min(a.x, b.x),
		y: Math.min(a.y, b.y),
		width: Math.abs(a.x - b.x),
		height: Math.abs(a.y - b.y),
		rotation: frame.rotation,
	};
}

/** The sheet a page of this displayed size goes on, turned to match it unless an orientation is forced. */
export function sheetFor(view: Size, options: ResizeOptions): Size {
	const short = Math.min(options.paper.width, options.paper.height);
	const long = Math.max(options.paper.width, options.paper.height);
	const landscape =
		options.orientation === 'auto' ? view.width > view.height : options.orientation === 'landscape';
	return landscape ? { width: long, height: short } : { width: short, height: long };
}

/** Scale factor and where the page's content lands on the sheet (displayed coordinates). */
export function placement(
	view: Size,
	options: ResizeOptions,
): { sheet: Size; scale: number; content: ViewBox } {
	const sheet = sheetFor(view, options);
	const room = { width: sheet.width - 2 * options.margin, height: sheet.height - 2 * options.margin };
	if (room.width < MIN_SIZE || room.height < MIN_SIZE)
		throw new Error('The margin leaves no room on the paper.');
	let scale = Math.min(room.width / view.width, room.height / view.height);
	if (!options.enlarge) scale = Math.min(scale, 1);
	const width = view.width * scale;
	const height = view.height * scale;
	return {
		sheet,
		scale,
		content: { x: (sheet.width - width) / 2, y: (sheet.height - height) / 2, width, height },
	};
}

/** What a page looks like after `plan`: its sheet size, and which part of the original goes where. */
export interface ResultView {
	/** Size of the result as displayed. */
	sheet: Size;
	/** The part of the original displayed page that is kept. */
	source: ViewBox;
	/** Where it appears on the result. */
	target: ViewBox;
	scale: number;
}

export function resultView(view: Size, plan: PagePlan): ResultView {
	const source = plan.crop
		? cropBox(view, plan.crop)
		: { x: 0, y: 0, width: view.width, height: view.height };
	if (!plan.resize)
		return {
			sheet: { width: source.width, height: source.height },
			source,
			target: { ...source, x: 0, y: 0 },
			scale: 1,
		};
	const { sheet, scale, content } = placement({ width: source.width, height: source.height }, plan.resize);
	return { sheet, source, target: content, scale };
}

/** The affine map through three points: user space of `from` → user space of `to`, via the displayed page. */
function frameMatrix(from: PageFrame, to: PageFrame, content: ViewBox, scale: number): Matrix {
	const map = (x: number, y: number) => {
		const v = toViewSpace(from, x, y);
		return toUserSpace(to, content.x + v.x * scale, content.y + v.y * scale);
	};
	const o = map(0, 0);
	const ex = map(1, 0);
	const ey = map(0, 1);
	return [ex.x - o.x, ex.y - o.y, ey.x - o.x, ey.y - o.y, o.x, o.y];
}

const apply = (m: Matrix, x: number, y: number) => ({
	x: m[0] * x + m[2] * y + m[4],
	y: m[1] * x + m[3] * y + m[5],
});

// ----- Reading and writing pages -----

function numbers(obj: PDFObject | undefined, context: PDFContext): number[] | undefined {
	const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
	if (!(value instanceof PDFArray)) return undefined;
	const out = value.asArray().map((item) => {
		const n = item instanceof PDFRef ? context.lookup(item) : item;
		return n instanceof PDFNumber ? n.asNumber() : NaN;
	});
	return out.every(Number.isFinite) ? out : undefined;
}

function rect(context: PDFContext, dict: PDFDict, key: string): [number, number, number, number] | undefined {
	const list = numbers(dict.get(PDFName.of(key)), context);
	if (!list || list.length !== 4) return undefined;
	const [x1, y1, x2, y2] = list as [number, number, number, number];
	return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

function setRect(context: PDFContext, dict: PDFDict, key: string, r: [number, number, number, number]): void {
	dict.set(PDFName.of(key), context.obj(r.map(round)));
}

function transformRect(m: Matrix, r: [number, number, number, number]): [number, number, number, number] {
	const points = [apply(m, r[0], r[1]), apply(m, r[2], r[3]), apply(m, r[0], r[3]), apply(m, r[2], r[1])];
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function intersect(
	a: [number, number, number, number],
	b: [number, number, number, number],
): [number, number, number, number] | undefined {
	const r: [number, number, number, number] = [
		Math.max(a[0], b[0]),
		Math.max(a[1], b[1]),
		Math.min(a[2], b[2]),
		Math.min(a[3], b[3]),
	];
	return r[2] - r[0] > 0 && r[3] - r[1] > 0 ? r : undefined;
}

function describeSize(view: Size): string {
	const mm = (n: number) => Math.round((n * 25.4) / 72);
	return `${mm(view.width)} × ${mm(view.height)} mm`;
}

/** Set the page's CropBox to cut `margins` from it as displayed; the TrimBox is narrowed to match. */
function cropPage(page: PDFPage, index: number, margins: Margins): void {
	const frame = pageFrame(page);
	const view = viewSize(frame);
	const box = cropBox(view, margins);
	if (Object.values(margins).some((m) => !Number.isFinite(m) || m < 0))
		throw new Error('Margins must be 0 or more.');
	if (box.width < MIN_SIZE || box.height < MIN_SIZE)
		throw new Error(`The margins are bigger than page ${index + 1} (${describeSize(view)}).`);
	const next = croppedFrame(frame, margins);
	const crop: [number, number, number, number] = [next.x, next.y, next.x + next.width, next.y + next.height];
	const { context } = page.doc;
	setRect(context, page.node, 'CropBox', crop);
	const trim = rect(context, page.node, 'TrimBox');
	if (trim) setRect(context, page.node, 'TrimBox', intersect(trim, crop) ?? crop);
}

/** Put the page on a new sheet, scaling its content. Returns the matrix applied to its content. */
function resizePage(page: PDFPage, options: ResizeOptions): Matrix {
	const { context } = page.doc;
	const node = page.node;
	const frame = pageFrame(page);
	const view = viewSize(frame);
	const unitValue = node.lookup(PDFName.of('UserUnit'));
	const unit = unitValue instanceof PDFNumber && unitValue.asNumber() > 0 ? unitValue.asNumber() : 1;
	const paper = { width: options.paper.width / unit, height: options.paper.height / unit };
	const { sheet, scale, content } = placement(view, { ...options, paper, margin: options.margin / unit });
	const turned = frame.rotation === 90 || frame.rotation === 270;
	const media = turned ? { width: sheet.height, height: sheet.width } : sheet;
	const target: PageFrame = { x: 0, y: 0, ...media, rotation: frame.rotation };
	const m = frameMatrix(frame, target, content, scale);

	// Wrap the content: transform it, and clip it to what was visible before.
	const prefix = context.flateStream(
		`q ${m.map(precise).join(' ')} cm ${[frame.x, frame.y, frame.width, frame.height].map(round).join(' ')} re W n\n`,
	);
	const suffix = context.flateStream('\nQ');
	const contents = node.get(PDFName.of('Contents'));
	const resolved = contents instanceof PDFRef ? context.lookup(contents) : contents;
	const old = resolved instanceof PDFArray ? resolved.asArray() : contents ? [contents] : [];
	node.set(PDFName.of('Contents'), context.obj([context.register(prefix), ...old, context.register(suffix)]));

	const mediaBox: [number, number, number, number] = [0, 0, media.width, media.height];
	const boxes = new Map<string, [number, number, number, number]>();
	for (const key of ['BleedBox', 'TrimBox', 'ArtBox']) {
		const box = rect(context, node, key);
		if (box) boxes.set(key, intersect(transformRect(m, box), mediaBox) ?? mediaBox);
	}
	setRect(context, node, 'MediaBox', mediaBox);
	// The whole sheet shows; a CropBox inherited from the page tree must be overridden, not just removed.
	node.delete(PDFName.of('CropBox'));
	if (page.node.getInheritableAttribute(PDFName.of('CropBox'))) setRect(context, node, 'CropBox', mediaBox);
	for (const [key, box] of boxes) setRect(context, node, key, box);
	// The old thumbnail no longer matches.
	node.delete(PDFName.of('Thumb'));

	// Annotations move and scale with the content; their appearances follow their rectangles.
	const annots = node.lookup(PDFName.of('Annots'));
	if (annots instanceof PDFArray)
		for (const item of annots.asArray()) {
			const annot = item instanceof PDFRef ? context.lookup(item) : item;
			if (annot instanceof PDFDict) transformAnnotation(context, annot, m, scale);
		}
	return m;
}

function transformPoints(context: PDFContext, dict: PDFDict, key: string, m: Matrix): void {
	const list = numbers(dict.get(PDFName.of(key)), context);
	if (!list || list.length % 2) return;
	const out: number[] = [];
	for (let i = 0; i < list.length; i += 2) {
		const p = apply(m, list[i]!, list[i + 1]!);
		out.push(round(p.x), round(p.y));
	}
	dict.set(PDFName.of(key), context.obj(out));
}

function transformAnnotation(context: PDFContext, annot: PDFDict, m: Matrix, scale: number): void {
	const r = rect(context, annot, 'Rect');
	if (r) setRect(context, annot, 'Rect', transformRect(m, r));
	for (const key of ['QuadPoints', 'Vertices', 'L', 'CL']) transformPoints(context, annot, key, m);
	const ink = annot.lookup(PDFName.of('InkList'));
	if (ink instanceof PDFArray)
		for (let i = 0; i < ink.size(); i++) {
			const list = numbers(ink.get(i), context);
			if (!list || list.length % 2) continue;
			const out: number[] = [];
			for (let j = 0; j < list.length; j += 2) {
				const p = apply(m, list[j]!, list[j + 1]!);
				out.push(round(p.x), round(p.y));
			}
			ink.set(i, context.obj(out));
		}
	const rd = numbers(annot.get(PDFName.of('RD')), context);
	if (rd?.length === 4) annot.set(PDFName.of('RD'), context.obj(rd.map((n) => round(n * scale))));
}

/** Move explicit destinations ([page /XYZ left top zoom] and friends) that point at resized pages. */
function transformDestinations(doc: PDFDocument, moved: Map<string, Matrix>): void {
	const { context } = doc;
	const seen = new Set<PDFArray>();
	const fix = (obj: PDFObject | undefined, depth = 0): void => {
		const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
		if (value instanceof PDFDict && depth < 4) {
			fix(value.get(PDFName.of('D')), depth + 1);
			return;
		}
		if (!(value instanceof PDFArray) || seen.has(value) || value.size() < 2) return;
		const target = value.get(0);
		const m = target instanceof PDFRef ? moved.get(target.tag) : undefined;
		if (!m) return;
		seen.add(value);
		const kind = value.lookup(1);
		const num = (i: number) => {
			const n = value.lookup(i);
			return n instanceof PDFNumber ? n.asNumber() : undefined;
		};
		const set = (i: number, n: number) => value.set(i, PDFNumber.of(round(n)));
		const type = kind instanceof PDFName ? kind.decodeText() : '';
		if (type === 'XYZ') {
			const left = num(2);
			const top = num(3);
			const p = apply(m, left ?? 0, top ?? 0);
			if (left !== undefined) set(2, p.x);
			if (top !== undefined) set(3, p.y);
		} else if (type === 'FitH' || type === 'FitBH') {
			const top = num(2);
			if (top !== undefined) set(2, apply(m, 0, top).y);
		} else if (type === 'FitV' || type === 'FitBV') {
			const left = num(2);
			if (left !== undefined) set(2, apply(m, left, 0).x);
		} else if (type === 'FitR') {
			const r = [2, 3, 4, 5].map(num);
			if (r.every((n) => n !== undefined)) {
				const t = transformRect(m, r as [number, number, number, number]);
				t.forEach((n, i) => set(i + 2, n));
			}
		}
	};
	const action = (obj: PDFObject | undefined) => {
		const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
		if (value instanceof PDFDict && value.lookup(PDFName.of('S')) === PDFName.of('GoTo'))
			fix(value.get(PDFName.of('D')));
		else fix(value);
	};
	const { catalog } = doc;
	action(catalog.get(PDFName.of('OpenAction')));
	// Bookmarks.
	const outlines = catalog.lookup(PDFName.of('Outlines'));
	const visited = new Set<string>();
	const walk = (first: PDFObject | undefined, depth: number) => {
		let ref = first;
		while (ref instanceof PDFRef && !visited.has(ref.tag) && depth < 64) {
			visited.add(ref.tag);
			const item = context.lookup(ref);
			if (!(item instanceof PDFDict)) break;
			fix(item.get(PDFName.of('Dest')));
			action(item.get(PDFName.of('A')));
			walk(item.get(PDFName.of('First')), depth + 1);
			ref = item.get(PDFName.of('Next'));
		}
	};
	if (outlines instanceof PDFDict) walk(outlines.get(PDFName.of('First')), 0);
	// Named destinations.
	const dests = catalog.lookup(PDFName.of('Dests'));
	if (dests instanceof PDFDict) for (const [, value] of dests.entries()) fix(value);
	const names = catalog.lookup(PDFName.of('Names'));
	const tree = names instanceof PDFDict ? names.lookup(PDFName.of('Dests')) : undefined;
	const visitTree = (node: PDFObject | undefined, depth: number) => {
		const value = node instanceof PDFRef ? context.lookup(node) : node;
		if (!(value instanceof PDFDict) || depth > 32) return;
		const list = value.lookup(PDFName.of('Names'));
		if (list instanceof PDFArray) for (let i = 1; i < list.size(); i += 2) fix(list.get(i));
		const kids = value.lookup(PDFName.of('Kids'));
		if (kids instanceof PDFArray) for (const kid of kids.asArray()) visitTree(kid, depth + 1);
	};
	visitTree(tree, 0);
	// Links and other annotations on every page.
	for (const page of doc.getPages()) {
		const annots = page.node.lookup(PDFName.of('Annots'));
		if (!(annots instanceof PDFArray)) continue;
		for (const item of annots.asArray()) {
			const annot = item instanceof PDFRef ? context.lookup(item) : item;
			if (!(annot instanceof PDFDict)) continue;
			fix(annot.get(PDFName.of('Dest')));
			action(annot.get(PDFName.of('A')));
		}
	}
}

/** Crop and/or resize pages: `plans[i]` for page i (undefined leaves it as it is). */
export async function resizePdf(bytes: Uint8Array, plans: (PagePlan | undefined)[]): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	const list = doc.getPages();
	const moved = new Map<string, Matrix>();
	let changed = false;
	list.forEach((page, i) => {
		const plan = plans[i];
		if (!plan) return;
		if (plan.crop && Object.values(plan.crop).some(Boolean)) {
			cropPage(page, i, plan.crop);
			changed = true;
		}
		if (plan.resize) {
			moved.set(page.ref.tag, resizePage(page, plan.resize));
			changed = true;
		}
	});
	if (!changed) throw new Error('Nothing to change: set some margins or choose a paper size.');
	if (moved.size) transformDestinations(doc, moved);
	return doc.save({ updateFieldAppearances: false });
}

// ----- Finding white margins -----

/** Pixel bounds of everything that isn't (near) white, or undefined for a blank page. Right and bottom are exclusive. */
export function contentBounds(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	threshold = 245,
): { left: number; top: number; right: number; bottom: number } | undefined {
	const ink = (p: number) => {
		const i = p * 4;
		// Transparent pixels count as white paper.
		return (
			rgba[i + 3]! > 16 && (rgba[i]! < threshold || rgba[i + 1]! < threshold || rgba[i + 2]! < threshold)
		);
	};
	const rowHasInk = (y: number) => {
		for (let x = 0, p = y * width; x < width; x++, p++) if (ink(p)) return true;
		return false;
	};
	let top = 0;
	while (top < height && !rowHasInk(top)) top++;
	if (top === height) return undefined;
	let bottom = height;
	while (bottom > top && !rowHasInk(bottom - 1)) bottom--;
	let left = width;
	let right = 0;
	for (let y = top; y < bottom; y++) {
		for (let x = 0, p = y * width; x < left; x++, p++)
			if (ink(p)) {
				left = x;
				break;
			}
		for (let x = width - 1, p = y * width + x; x >= right; x--, p--)
			if (ink(p)) {
				right = x + 1;
				break;
			}
	}
	return { left, top, right, bottom };
}

/**
 * Margins (points, as displayed) that trim a page down to its content, from
 * content bounds found on a `pixels` render of it, leaving `padding` points.
 */
export function trimMargins(
	bounds: { left: number; top: number; right: number; bottom: number },
	pixels: Size,
	view: Size,
	padding: number,
): Margins {
	const sx = view.width / pixels.width;
	const sy = view.height / pixels.height;
	const clamp = (n: number) => Math.max(0, Math.floor(n * 100) / 100);
	return {
		left: clamp(bounds.left * sx - padding),
		right: clamp((pixels.width - bounds.right) * sx - padding),
		top: clamp(bounds.top * sy - padding),
		bottom: clamp((pixels.height - bounds.bottom) * sy - padding),
	};
}

/** The smallest of each margin, so the same crop keeps every page's content. */
export function commonMargins(list: Margins[]): Margins {
	if (!list.length) return { ...NO_MARGINS };
	const min = (key: keyof Margins) => Math.min(...list.map((m) => m[key]));
	return { top: min('top'), right: min('right'), bottom: min('bottom'), left: min('left') };
}

// ----- Describing -----

export function formatSize(size: Size, unit: Unit): string {
	const value = (n: number) => {
		const v = fromPoints(n, unit);
		return unit === 'mm' || unit === 'pt' ? String(Math.round(v)) : v.toFixed(unit === 'cm' ? 1 : 2);
	};
	return `${value(size.width)} × ${value(size.height)}${unit === 'in' ? '″' : ` ${unit}`}`;
}

/** e.g. "Crops 3 pages and puts all 12 pages on A4." */
export function describePlans(plans: (PagePlan | undefined)[], paperName: string): string {
	const cropped = plans.filter((p) => p?.crop && Object.values(p.crop).some(Boolean)).length;
	const resized = plans.filter((p) => p?.resize).length;
	const all = plans.length;
	const which = (n: number) => (n === all ? (all === 1 ? 'the page' : `all ${pages(all)}`) : pages(n));
	const parts: string[] = [];
	if (cropped) parts.push(`crops ${which(cropped)}`);
	if (resized)
		parts.push(
			`puts ${resized === cropped ? (resized === 1 ? 'it' : 'them') : which(resized)} on ${paperName}`,
		);
	if (!parts.length) return 'Nothing to change yet: set some margins or choose a paper size.';
	const text = parts.join(' and ');
	return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}
