/** Add page numbers (or any header/footer text) to a PDF. Pure: works on bytes, no DOM. */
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
} from '~/lib/pdf-stamp';

export const POSITIONS = {
	'top-left': 'Top left',
	'top-center': 'Top centre',
	'top-right': 'Top right',
	'bottom-left': 'Bottom left',
	'bottom-center': 'Bottom centre',
	'bottom-right': 'Bottom right',
} as const;
export type Position = keyof typeof POSITIONS;

export const PRESETS = ['{n}', 'Page {n}', 'Page {n} of {total}', '{n} / {total}', '- {n} -'];

export interface NumberingOptions {
	position: Position;
	/** The text to add: {n} is the page's number and {total} the last number. */
	format: string;
	/** The number of the first numbered page. */
	start: number;
	/** Pad numbers with zeros to this many digits (0: no padding), e.g. for Bates numbers. */
	digits: number;
	/** Swap left and right on even pages, so numbers sit on the outer edge when printed double-sided. */
	mirror: boolean;
	font: FontId;
	/** Font size in points. */
	size: number;
	/** Distance from the edge of the page, in points. */
	margin: number;
	/** "#rrggbb". */
	color: string;
}

export const DEFAULTS: NumberingOptions = {
	position: 'bottom-center',
	format: '{n}',
	start: 1,
	digits: 0,
	mirror: false,
	font: 'helvetica',
	size: 10,
	margin: 24,
	color: '#000000',
};

export interface PageLabel {
	/** 0-based page index. */
	index: number;
	text: string;
	align: 'left' | 'center' | 'right';
	edge: 'top' | 'bottom';
}

const whole = (value: number, min: number, max: number, message: string): number => {
	if (!Number.isInteger(value) || value < min || value > max) throw new Error(message);
	return value;
};

/** Check the options, throwing a readable error for the first problem. */
export function checkOptions(options: NumberingOptions): void {
	if (!Object.hasOwn(POSITIONS, options.position)) throw new Error('Choose where the numbers go.');
	if (!isFontId(options.font)) throw new Error('Choose a font.');
	if (!options.format.trim()) throw new Error('Enter the text to add, using {n} for the page number.');
	whole(options.start, 0, 999_999_999, 'Start at a whole number from 0.');
	whole(options.digits, 0, 12, 'Digits must be a whole number from 0 to 12.');
	if (!(options.size >= 4 && options.size <= 144)) throw new Error('Choose a font size from 4 to 144 pt.');
	if (!(options.margin >= 0 && options.margin <= 500)) throw new Error('Choose a margin from 0 to 500 pt.');
}

/** Fill in a label: formatLabel("Page {n} of {total}", 3, 9, 0) → "Page 3 of 9". */
export function formatLabel(format: string, n: number, total: number, digits: number): string {
	const pad = (value: number) => String(value).padStart(digits, '0');
	return format.replace(/\{(n|total)\}/gi, (_, key: string) => pad(key.toLowerCase() === 'n' ? n : total));
}

/**
 * What to write on each page: the `selected` pages (0-based, ascending) are
 * numbered in order from `options.start`.
 */
export function planLabels(selected: number[], options: NumberingOptions): PageLabel[] {
	checkOptions(options);
	const [edge, side] = options.position.split('-') as [PageLabel['edge'], PageLabel['align']];
	const total = options.start + selected.length - 1;
	return selected.map((index, k) => {
		let align = side;
		// Page 2, 4… are left-hand pages in a double-sided print: their outer edge is the left.
		if (options.mirror && index % 2 === 1 && side !== 'center') align = side === 'left' ? 'right' : 'left';
		return {
			index,
			text: formatLabel(options.format, options.start + k, total, options.digits),
			align,
			edge,
		};
	});
}

/** e.g. 'Numbers all 12 pages, from “1” to “12”.' */
export function describeLabels(labels: PageLabel[], pageCount: number): string {
	if (!labels.length) return 'No pages selected.';
	const which =
		labels.length === pageCount ? `all ${pages(pageCount)}` : describePages(labels.map((l) => l.index));
	const first = labels[0]!.text;
	const last = labels[labels.length - 1]!.text;
	const range = labels.length === 1 ? `with “${first}”` : `from “${first}” to “${last}”`;
	return `Numbers ${which}, ${range}.`;
}

/** For several PDFs: e.g. "Numbers every page of 3 PDFs, each starting at 1." */
export function describeLabelsBatch(pageList: string, start: number, files: number): string {
	const which = pageList.trim() ? `pages ${pageList.trim()} of each of` : 'every page of';
	return `Numbers ${which} ${files} PDFs, each starting at ${start}.`;
}

/** Draw `labels` on `doc` (indices are pages of `doc`). */
export async function stampLabels(
	doc: PDFDocument,
	labels: PageLabel[],
	options: NumberingOptions,
): Promise<void> {
	checkOptions(options);
	const font = await embedFont(doc, options.font);
	const style = { font, size: options.size, color: hexColor(options.color) };
	const ascent = font.heightAtSize(options.size, { descender: false });
	for (const label of labels) {
		assertDrawable(font, label.text, 'The page number text');
		const page = doc.getPage(label.index);
		const frame = pageFrame(page);
		const { width, height } = viewSize(frame);
		const textWidth = font.widthOfTextAtSize(label.text, options.size);
		const x =
			label.align === 'left'
				? options.margin
				: label.align === 'right'
					? width - options.margin - textWidth
					: (width - textWidth) / 2;
		const y = label.edge === 'bottom' ? options.margin : height - options.margin - ascent;
		drawViewText(page, frame, label.text, x, y, style);
	}
}

/** Add numbers to the `selected` pages (0-based, ascending) and save. Everything else is kept. */
export async function addPageNumbers(
	bytes: Uint8Array,
	selected: number[],
	options: NumberingOptions,
): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	await stampLabels(doc, planLabels(selected, options), options);
	return doc.save();
}
