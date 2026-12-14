/** Stamp a text watermark on PDF pages. Pure: works on bytes, no DOM. */
import type { PDFDocument } from 'pdf-lib';
import { describePages, loadPdf, pages } from '~/lib/pdf';
import {
	assertDrawable,
	drawViewText,
	embedFont,
	hexColor,
	isFontId,
	pageFrame,
	viewSize,
	type FontId,
	type Size,
} from '~/lib/pdf-stamp';

export type Layout = 'center' | 'tile';

export interface WatermarkOptions {
	text: string;
	font: FontId;
	/** Font size in points; 0 picks a size that fits the page. */
	size: number;
	/** "#rrggbb". */
	color: string;
	/** 0 (invisible) to 1 (solid). */
	opacity: number;
	/** Anticlockwise, in degrees. */
	angle: number;
	/** One mark in the middle of the page, or repeated across it. */
	layout: Layout;
}

export const DEFAULTS: WatermarkOptions = {
	text: 'CONFIDENTIAL',
	font: 'helvetica-bold',
	size: 0,
	color: '#d32f2f',
	opacity: 0.3,
	angle: 45,
	layout: 'center',
};

/** Check the options, throwing a readable error for the first problem. */
export function checkOptions(options: WatermarkOptions): void {
	if (!options.text.trim()) throw new Error('Enter the watermark text.');
	if (!isFontId(options.font)) throw new Error('Choose a font.');
	if (options.layout !== 'center' && options.layout !== 'tile') throw new Error('Choose a layout.');
	if (!(options.size === 0 || (options.size >= 4 && options.size <= 500)))
		throw new Error('Choose a font size from 4 to 500 pt, or 0 to fit the page.');
	if (!(options.opacity > 0 && options.opacity <= 1)) throw new Error('Choose an opacity above 0%.');
	if (!Number.isFinite(options.angle)) throw new Error('Enter an angle in degrees.');
}

export interface TextMetrics {
	/** Width and cap height of the text at a font size of 1. */
	width: number;
	ascent: number;
}

const radians = (deg: number) => (deg * Math.PI) / 180;

/**
 * The font size for a watermark on a `page`: the size asked for, or with 0, the
 * largest size whose turned text fits within 80% of the page (one mark) or a
 * size that suits a repeated pattern (tiled).
 */
export function fitSize(
	metrics: TextMetrics,
	page: Size,
	angle: number,
	layout: Layout,
	size: number,
): number {
	if (size > 0) return size;
	if (layout === 'tile') return Math.max(8, Math.min(page.width, page.height) / 16);
	const cos = Math.abs(Math.cos(radians(angle)));
	const sin = Math.abs(Math.sin(radians(angle)));
	const across = metrics.width * cos + metrics.ascent * sin;
	const down = metrics.width * sin + metrics.ascent * cos;
	return Math.min((0.8 * page.width) / across, (0.8 * page.height) / down, 500);
}

/**
 * Where each copy of the text starts (its baseline origin, in view coordinates),
 * so that the turned text is centred on the page or tiled over all of it.
 */
export function placements(
	page: Size,
	metrics: TextMetrics,
	size: number,
	angle: number,
	layout: Layout,
): { x: number; y: number }[] {
	const along = { x: Math.cos(radians(angle)), y: Math.sin(radians(angle)) };
	const up = { x: -along.y, y: along.x };
	const width = metrics.width * size;
	const ascent = metrics.ascent * size;
	const originFor = (cx: number, cy: number) => ({
		x: cx - (width / 2) * along.x - (ascent / 2) * up.x,
		y: cy - (width / 2) * along.y - (ascent / 2) * up.y,
	});
	const cx = page.width / 2;
	const cy = page.height / 2;
	if (layout === 'center') return [originFor(cx, cy)];

	// Rows of copies along the text's direction, each row shifted by half a step.
	const stepAlong = width + size * 3;
	const stepUp = size * 4;
	const reach = Math.hypot(page.width, page.height) / 2 + stepAlong;
	const radius = width / 2 + size;
	const out: { x: number; y: number }[] = [];
	const rows = Math.ceil(reach / stepUp);
	const columns = Math.ceil(reach / stepAlong) + 1;
	for (let row = -rows; row <= rows; row++) {
		const shift = row % 2 ? stepAlong / 2 : 0;
		for (let col = -columns; col <= columns; col++) {
			const u = col * stepAlong + shift;
			const v = row * stepUp;
			const x = cx + u * along.x + v * up.x;
			const y = cy + u * along.y + v * up.y;
			if (x < -radius || x > page.width + radius || y < -radius || y > page.height + radius) continue;
			out.push(originFor(x, y));
		}
	}
	return out;
}

/** e.g. "Adds “CONFIDENTIAL” to all 4 pages." */
export function describeWatermark(text: string, selected: number[], pageCount: number): string {
	if (!selected.length) return 'No pages selected.';
	const which = selected.length === pageCount ? `all ${pages(pageCount)}` : describePages(selected);
	return `Adds “${text.trim()}” to ${which}.`;
}

/** For several PDFs: e.g. "Adds “DRAFT” to every page of 3 PDFs." */
export function describeWatermarkBatch(text: string, pageList: string, files: number): string {
	const which = pageList.trim() ? `pages ${pageList.trim()} of each of` : 'every page of';
	return `Adds “${text.trim()}” to ${which} ${files} PDFs.`;
}

/** Draw the watermark on the given pages of `doc` (0-based). */
export async function stampWatermark(
	doc: PDFDocument,
	selected: number[],
	options: WatermarkOptions,
): Promise<void> {
	checkOptions(options);
	const text = options.text.trim();
	const font = await embedFont(doc, options.font);
	assertDrawable(font, text, 'The watermark');
	const metrics = {
		width: font.widthOfTextAtSize(text, 1),
		ascent: font.heightAtSize(1, { descender: false }),
	};
	const color = hexColor(options.color);
	for (const index of selected) {
		const page = doc.getPage(index);
		const frame = pageFrame(page);
		const view = viewSize(frame);
		const size = fitSize(metrics, view, options.angle, options.layout, options.size);
		const style = { font, size, color, opacity: options.opacity };
		for (const { x, y } of placements(view, metrics, size, options.angle, options.layout)) {
			drawViewText(page, frame, text, x, y, style, options.angle);
		}
	}
}

/** Add the watermark to the `selected` pages (0-based) and save. Everything else is kept. */
export async function addWatermark(
	bytes: Uint8Array,
	selected: number[],
	options: WatermarkOptions,
): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	await stampWatermark(doc, selected, options);
	return doc.save();
}
