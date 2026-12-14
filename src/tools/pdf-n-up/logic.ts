/**
 * Pages per sheet: print several PDF pages on each sheet, or arrange them as a
 * folded booklet. Pure: works on bytes, no DOM.
 */
import { degrees, grayscale, PDFArray, PDFDict, PDFName, type PDFDocument } from 'pdf-lib';
import { bakeAppearance } from '~/lib/pdf-annotations';
import { createPdf, loadPdf, pages } from '~/lib/pdf';
import { pageFrame, viewSize, type Rotation, type Size } from '~/lib/pdf-stamp';

export const SHEETS = {
	a4: { label: 'A4', width: 595.28, height: 841.89 },
	letter: { label: 'Letter', width: 612, height: 792 },
	a3: { label: 'A3', width: 841.89, height: 1190.55 },
	legal: { label: 'Legal', width: 612, height: 1008 },
	tabloid: { label: 'Tabloid', width: 792, height: 1224 },
	a5: { label: 'A5', width: 419.53, height: 595.28 },
} as const;
export type SheetId = keyof typeof SHEETS | 'first';

export const PER_SHEET = [2, 4, 6, 8, 9, 16] as const;

export interface NupOptions {
	/** Pages on each side of a sheet, or "booklet": two per side, ordered for folding. */
	layout: (typeof PER_SHEET)[number] | 'booklet';
	/** Paper size, or "first" for the size of the PDF's first page. */
	sheet: SheetId;
	orientation: 'auto' | 'portrait' | 'landscape';
	/** Fill rows left to right ("across") or columns top to bottom ("down"). */
	order: 'across' | 'down';
	/** Space around the edge of the sheet, in points. */
	margin: number;
	/** Space between pages, in points. */
	gap: number;
	/** Draw a thin line around each page. */
	border: boolean;
}

export const DEFAULTS: NupOptions = {
	layout: 2,
	sheet: 'a4',
	orientation: 'auto',
	order: 'across',
	margin: 18,
	gap: 12,
	border: false,
};

export interface Cell {
	/** Bottom-left corner and size on the sheet, in points. */
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Columns and rows for `perSheet` pages on a portrait or landscape sheet. */
export function grid(perSheet: number, landscape: boolean): { cols: number; rows: number } {
	const shapes: Record<number, [number, number]> = {
		2: [2, 1],
		4: [2, 2],
		6: [3, 2],
		8: [4, 2],
		9: [3, 3],
		16: [4, 4],
	};
	const [wide, narrow] = shapes[perSheet] ?? [1, 1];
	return landscape ? { cols: wide, rows: narrow } : { cols: narrow, rows: wide };
}

/** The cells of a sheet in reading order. */
export function cells(
	sheet: Size,
	cols: number,
	rows: number,
	margin: number,
	gap: number,
	order: NupOptions['order'],
): Cell[] {
	const width = (sheet.width - 2 * margin - (cols - 1) * gap) / cols;
	const height = (sheet.height - 2 * margin - (rows - 1) * gap) / rows;
	if (!(width > 0 && height > 0))
		throw new Error('The margins and gaps leave no room for the pages. Make them smaller.');
	const out: Cell[] = [];
	const at = (col: number, row: number): Cell => ({
		x: margin + col * (width + gap),
		y: sheet.height - margin - (row + 1) * height - row * gap,
		width,
		height,
	});
	if (order === 'across') for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(at(c, r));
	else for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) out.push(at(c, r));
	return out;
}

/** How much a `page` must shrink to fit a `cell`. */
export function fitScale(page: Size, cell: Size): number {
	return Math.min(cell.width / page.width, cell.height / page.height);
}

/** The sheet size to use, turned the way the options (or, for "auto", the first page) suit best. */
export function sheetSize(options: NupOptions, first: Size): Size {
	const base = options.sheet === 'first' ? first : SHEETS[options.sheet];
	const portrait = { width: Math.min(base.width, base.height), height: Math.max(base.width, base.height) };
	const landscape = { width: portrait.height, height: portrait.width };
	if (options.layout === 'booklet') return landscape;
	if (options.orientation !== 'auto') return options.orientation === 'portrait' ? portrait : landscape;
	const scaleOn = (sheet: Size, wide: boolean) => {
		const { cols, rows } = grid(options.layout as number, wide);
		try {
			return fitScale(first, cells(sheet, cols, rows, options.margin, options.gap, options.order)[0]!);
		} catch {
			return 0;
		}
	};
	return scaleOn(landscape, true) > scaleOn(portrait, false) ? landscape : portrait;
}

/**
 * Which page goes in each slot of each sheet side (null: left blank).
 * A booklet is padded to a multiple of four pages and ordered so that the
 * printed sheets, folded in half and stacked, read in order.
 */
export function imposition(pageCount: number, layout: NupOptions['layout']): (number | null)[][] {
	if (layout === 'booklet') {
		const total = Math.ceil(pageCount / 4) * 4;
		const page = (n: number) => (n < pageCount ? n : null);
		const sides: (number | null)[][] = [];
		for (let s = 0; s < total / 4; s++) {
			sides.push([page(total - 1 - 2 * s), page(2 * s)]);
			sides.push([page(2 * s + 1), page(total - 2 - 2 * s)]);
		}
		return sides;
	}
	const sides: (number | null)[][] = [];
	for (let start = 0; start < pageCount; start += layout) {
		sides.push(Array.from({ length: layout }, (_, i) => (start + i < pageCount ? start + i : null)));
	}
	return sides;
}

/**
 * Where to put the origin of a page's unrotated content (`width` × `height`
 * once scaled) so that, turned clockwise by `rotation`, it covers the box
 * whose bottom-left corner is (x, y).
 */
export function rotatedOrigin(
	x: number,
	y: number,
	width: number,
	height: number,
	rotation: Rotation,
): { x: number; y: number } {
	switch (rotation) {
		case 0:
			return { x, y };
		case 90:
			return { x, y: y + width };
		case 180:
			return { x: x + width, y: y + height };
		case 270:
			return { x: x + height, y };
	}
}

/** e.g. "10 pages on 3 sheets of A4 landscape, 4 per sheet" or "A booklet of 3 folded sheets…". */
export function describeLayout(pageCount: number, options: NupOptions, sheet: Size): string {
	const sides = imposition(pageCount, options.layout).length;
	const name = options.sheet === 'first' ? 'the first page’s size' : SHEETS[options.sheet].label;
	const turn = sheet.width > sheet.height ? 'landscape' : 'portrait';
	if (options.layout === 'booklet') {
		const sheets = sides / 2;
		const blanks = sides * 2 - pageCount;
		return `A booklet of ${sheets} sheet${sheets === 1 ? '' : 's'} (${name} landscape, printed on both sides and folded)${blanks ? `, with ${blanks} blank page${blanks === 1 ? '' : 's'} at the end` : ''}. Print double-sided, flipping on the short edge.`;
	}
	return `${pages(pageCount)} on ${sides} sheet${sides === 1 ? '' : 's'} of ${name} ${turn}, ${options.layout} per sheet.`;
}

/** Check the options, throwing a readable error for the first problem. */
export function checkOptions(options: NupOptions): void {
	if (options.layout !== 'booklet' && !PER_SHEET.includes(options.layout))
		throw new Error('Choose how many pages go on a sheet.');
	if (options.sheet !== 'first' && !Object.hasOwn(SHEETS, options.sheet))
		throw new Error('Choose a paper size.');
	if (!(options.margin >= 0 && options.margin <= 200)) throw new Error('Choose a margin from 0 to 200 pt.');
	if (!(options.gap >= 0 && options.gap <= 200)) throw new Error('Choose a gap from 0 to 200 pt.');
}

/**
 * Draw every annotation that has an appearance (filled-in form fields, stamps,
 * comments) into its page, since only page content is carried onto the sheets,
 * then drop the annotations.
 */
function bakeAnnotations(doc: PDFDocument): void {
	for (const page of doc.getPages()) {
		const annots = page.node.lookup(PDFName.of('Annots'));
		if (annots instanceof PDFArray) {
			for (const item of annots.asArray()) {
				const annot = doc.context.lookup(item);
				if (!(annot instanceof PDFDict)) continue;
				// Pop-up notes are only shown when their comment is opened.
				if (annot.get(PDFName.of('Subtype')) === PDFName.of('Popup')) continue;
				bakeAppearance(doc, page, annot);
			}
		}
		page.node.delete(PDFName.of('Annots'));
	}
}

/** Lay out every page of the PDF on new sheets and save. */
export async function nUp(bytes: Uint8Array, options: NupOptions): Promise<Uint8Array> {
	checkOptions(options);
	const source = await loadPdf(bytes);
	bakeAnnotations(source);
	const srcPages = source.getPages();
	const frames = srcPages.map(pageFrame);
	// Blank pages may have no content stream, which pdf-lib can't embed.
	for (const page of srcPages) {
		if (!page.node.get(PDFName.of('Contents'))) {
			const empty = source.context.register(source.context.stream(''));
			page.node.set(PDFName.of('Contents'), source.context.obj([empty]) as PDFArray);
		}
	}
	const out = await createPdf();
	const embedded = await out.embedPages(
		srcPages,
		frames.map((f) => ({ left: f.x, bottom: f.y, right: f.x + f.width, top: f.y + f.height })),
	);
	const sheet = sheetSize(options, viewSize(frames[0]!));
	const perSide = options.layout === 'booklet' ? 2 : options.layout;
	const { cols, rows } = grid(perSide, sheet.width > sheet.height);
	const slots = cells(sheet, cols, rows, options.margin, options.gap, options.order);
	for (const side of imposition(srcPages.length, options.layout)) {
		const page = out.addPage([sheet.width, sheet.height]);
		side.forEach((index, slot) => {
			if (index === null) return;
			const cell = slots[slot]!;
			const frame = frames[index]!;
			const shown = viewSize(frame);
			const scale = fitScale(shown, cell);
			const width = shown.width * scale;
			const height = shown.height * scale;
			const x = cell.x + (cell.width - width) / 2;
			const y = cell.y + (cell.height - height) / 2;
			const origin = rotatedOrigin(x, y, frame.width * scale, frame.height * scale, frame.rotation);
			page.drawPage(embedded[index]!, {
				...origin,
				xScale: scale,
				yScale: scale,
				rotate: degrees(-frame.rotation),
			});
			if (options.border)
				page.drawRectangle({ x, y, width, height, borderColor: grayscale(0.6), borderWidth: 0.5 });
		});
	}
	return out.save();
}
