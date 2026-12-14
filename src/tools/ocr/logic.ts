/**
 * OCR: turn what Tesseract read into plain text and a searchable PDF. Pure, no DOM: the page
 * renders each PDF page or image to grey pixels (`toPgm`), Tesseract reads them in a worker
 * (engine.ts), and its results come back here.
 *
 * Tesseract measures in pixels of the image it read, from the top left with y down. "View"
 * coordinates are points from the bottom-left corner of the page as displayed, y up, as in
 * ~/lib/pdf-stamp, which maps them into the page whatever its /Rotate and crop box.
 */
import {
	beginText,
	concatTransformationMatrix,
	drawObject,
	endText,
	popGraphicsState,
	pushGraphicsState,
	setCharacterSqueeze,
	setFontAndSize,
	setTextMatrix,
	setTextRenderingMode,
	showText,
	TextRenderingMode,
	PDFDict,
	PDFName,
	PDFNumber,
	type PDFFont,
	type PDFOperator,
	type PDFPage,
} from 'pdf-lib';
import { pngOrientation } from '~/lib/exif';
import { createPdf, describePages, loadPdf, pages } from '~/lib/pdf';
import { embedFont, pageFrame, toUserSpace, viewSize, type PageFrame } from '~/lib/pdf-stamp';
import { displaySize, imageKind, orientationMatrix, prepareJpeg } from '../images-to-pdf/logic';

// ----- The image Tesseract reads -----

/**
 * Flatten RGBA pixels onto white and turn them into an 8-bit grey PGM image. Tesseract reads
 * PGM directly and works in grey anyway, and unlike PNG it costs nothing to encode. The header
 * is padded with a comment because tesseract.js looks for an EXIF orientation tag in the first
 * 500 bytes of every image, and must not find one in the pixels.
 */
export function toPgm(rgba: ArrayLike<number>, width: number, height: number): Uint8Array {
	if (!(width > 0 && height > 0) || rgba.length < width * height * 4) throw new Error('No pixels to read.');
	const header = new TextEncoder().encode(`P5\n#${' '.repeat(500)}\n${width} ${height}\n255\n`);
	const out = new Uint8Array(header.length + width * height);
	out.set(header);
	for (let i = 0, o = header.length; o < out.length; i += 4, o++) {
		const grey = (rgba[i]! * 299 + rgba[i + 1]! * 587 + rgba[i + 2]! * 114) / 1000;
		out[o] = Math.round(255 - ((255 - grey) * rgba[i + 3]!) / 255);
	}
	return out;
}

// ----- What Tesseract read -----

/** A rectangle in the image's pixels: (x0, y0) top left, (x1, y1) bottom right. */
export interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** The parts of tesseract.js's `blocks` output this module reads. */
export interface TesseractBlock {
	paragraphs: {
		lines: {
			bbox: Box;
			/** Two points on the line's baseline. */
			baseline: Box;
			/** rowHeight: from the bottom of descenders to the top of ascenders. */
			rowAttributes?: { rowHeight?: number };
			words: { text: string; confidence: number; bbox: Box }[];
		}[];
	}[];
}

export interface OcrWord {
	text: string;
	box: Box;
	/** 0–100. */
	confidence: number;
}

export interface OcrLine {
	words: OcrWord[];
	/** Two points on the baseline. */
	baseline: Box;
	/** From the bottom of descenders to the top of ascenders, in pixels. */
	height: number;
}

export interface OcrPage {
	/** Pixels of the image Tesseract read per point of the page: 300 dpi is 300 / 72. */
	scale: number;
	lines: OcrLine[];
	text: string;
	/** Tesseract's mean confidence, 0–100. */
	confidence: number;
}

/** The lines and words in Tesseract's `blocks`, in reading order, empty ones left out. */
export function readLines(blocks: TesseractBlock[] | null | undefined): OcrLine[] {
	const lines: OcrLine[] = [];
	for (const block of blocks ?? []) {
		for (const paragraph of block.paragraphs) {
			for (const line of paragraph.lines) {
				const words = line.words
					.map((word) => ({ text: word.text.trim(), box: word.bbox, confidence: word.confidence }))
					.filter((word) => word.text && word.box.x1 > word.box.x0);
				if (!words.length) continue;
				const { baseline, bbox } = line;
				lines.push({
					words,
					// A baseline that doesn't run left to right is no use: lie the line flat on its box.
					baseline:
						baseline && baseline.x1 > baseline.x0
							? baseline
							: { x0: bbox.x0, y0: bbox.y1, x1: bbox.x1, y1: bbox.y1 },
					height: line.rowAttributes?.rowHeight || bbox.y1 - bbox.y0,
				});
			}
		}
	}
	return lines;
}

/** Tesseract's text, tidied: no spaces at line ends, no more than one blank line in a row. */
export function tidyText(text: string): string {
	return text
		.replace(/[ \t]+$/gm, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/** Below this confidence a word is probably misread. */
export const DOUBTFUL = 60;

export function wordStats(page: OcrPage): { words: number; doubtful: number } {
	let words = 0;
	let doubtful = 0;
	for (const line of page.lines) {
		for (const word of line.words) {
			words++;
			if (word.confidence < DOUBTFUL) doubtful++;
		}
	}
	return { words, doubtful };
}

/** How far to trust a page's text, from Tesseract's mean confidence. */
export function confidenceLevel(confidence: number): 'good' | 'fair' | 'poor' {
	return confidence >= 85 ? 'good' : confidence >= DOUBTFUL ? 'fair' : 'poor';
}

// ----- Placing words on the page -----

export interface PlacedWord {
	text: string;
	/** Left end of the word's baseline, in view coordinates. */
	x: number;
	y: number;
	/** Width of the word, in points. */
	width: number;
	/** Height of its line from descenders to ascenders, in points. */
	height: number;
	/** The last word of its line. */
	last: boolean;
}

/**
 * Where each word read from an image of a whole page goes on that page as displayed,
 * `viewHeight` points high: over the word, on its line's baseline.
 *
 * Words are drawn level even when the scan is a little crooked, each at the height its
 * line's baseline has under the middle of the word. Tilting them with the line would fit a
 * little better, but viewers and tools built on Poppler start a new word wherever text
 * drifts half a point off its baseline, which splits most tilted words in two.
 */
export function placeWords(page: OcrPage, viewHeight: number): PlacedWord[] {
	const k = 1 / page.scale;
	const out: PlacedWord[] = [];
	for (const line of page.lines) {
		const { x0, y0, x1, y1 } = line.baseline;
		const slope = (y1 - y0) / (x1 - x0);
		line.words.forEach((word, i) => {
			const { x0: left, y0: top, x1: right, y1: bottom } = word.box;
			// Kept within the word's box, should a baseline be wildly off.
			const base = Math.min(Math.max(y0 + ((left + right) / 2 - x0) * slope, top), bottom);
			out.push({
				text: word.text,
				x: left * k,
				y: viewHeight - base * k,
				width: (right - left) * k,
				height: line.height * k,
				last: i === line.words.length - 1,
			});
		});
	}
	return out;
}

// ----- The invisible text layer -----

/** Look-alikes for characters the standard PDF fonts lack (they cover Western European text). */
const SUBSTITUTES: Record<string, string> = {
	'‐': '-',
	'‑': '-',
	'‒': '-',
	'−': '-',
	'―': '—',
	'′': "'",
	'″': '"',
	'⁄': '/',
};

/**
 * `text` with only characters the font can show (`supported` code points): any other becomes
 * its plain form (ﬁ → fi, ā → a, − → -) or is left out. Also returns the characters left out.
 */
export function drawableText(
	text: string,
	supported: ReadonlySet<number>,
): { text: string; dropped: string[] } {
	const can = (s: string) => [...s].every((c) => supported.has(c.codePointAt(0)!));
	let out = '';
	const dropped: string[] = [];
	for (const char of text) {
		if (can(char)) {
			out += char;
			continue;
		}
		const plain = SUBSTITUTES[char] ?? char.normalize('NFKD').replace(/\p{M}/gu, '');
		if (plain && plain !== char && can(plain)) out += plain;
		else if (!dropped.includes(char)) dropped.push(char);
	}
	return { text: out, dropped };
}

const round = (n: number, places = 3) => {
	const f = 10 ** places;
	return Math.round(n * f) / f || 0;
};

/**
 * Write `words` onto `page` as invisible text (rendering mode 3): the page looks and prints
 * exactly as before, but its words can be searched, selected and copied where they appear.
 * Each word is stretched (Tz) to the width Tesseract measured and sized to its line, so a
 * selection covers the word in the image; a space follows every word but the last on its
 * line. Returns the characters the font can't show, which are left out.
 */
export function addTextLayer(
	page: PDFPage,
	font: PDFFont,
	words: PlacedWord[],
	frame: PageFrame = pageFrame(page),
): string[] {
	const supported = new Set(font.getCharacterSet());
	// Descenders to ascenders at size 1: a font size that spans the line's height.
	const em = font.heightAtSize(1);
	const ops: PDFOperator[] = [];
	const dropped = new Set<string>();
	let key: PDFName | undefined;
	let current = NaN;
	for (const word of words) {
		const drawable = drawableText(word.text, supported);
		for (const char of drawable.dropped) dropped.add(char);
		const size = round(word.height / em, 2);
		if (!drawable.text || !(size > 0) || !(word.width > 0)) continue;
		// Glyph by glyph: widthOfTextAtSize applies kerning, which a PDF's text doesn't get.
		const natural = [...drawable.text].reduce((sum, char) => sum + font.widthOfTextAtSize(char, size), 0);
		if (!(natural > 0)) continue;
		key ??= page.node.newFontDictionary(font.name, font.ref);
		if (size !== current) ops.push(setFontAndSize(key, size));
		current = size;
		const { x, y } = toUserSpace(frame, word.x, word.y);
		// The viewer turns the page clockwise by its rotation; turning the text back keeps it
		// upright (as drawViewText does).
		const turn = (frame.rotation * Math.PI) / 180;
		const cos = round(Math.cos(turn), 5);
		const sin = round(Math.sin(turn), 5);
		ops.push(
			setCharacterSqueeze(round((100 * word.width) / natural, 2)),
			setTextMatrix(cos, sin, -sin, cos, round(x, 2), round(y, 2)),
			showText(font.encodeText(word.last ? drawable.text : `${drawable.text} `)),
		);
	}
	if (ops.length) {
		page.pushOperators(
			pushGraphicsState(),
			beginText(),
			setTextRenderingMode(TextRenderingMode.Invisible),
			...ops,
			endText(),
			popGraphicsState(),
		);
	}
	return [...dropped];
}

/** The font of the text layer: one of the standard 14, so no font program is embedded. */
const LAYER_FONT = 'helvetica';

/**
 * Write the font's glyph widths into its dictionary. Standard fonts may leave them out, but
 * then viewers measure with whatever font they substitute (PDF.js and Chrome's viewer use
 * Foxit's), and each word of the text layer ends up a percent or two too long or short.
 * Call after the last `encodeText`, as embedding again would replace the dictionary.
 */
export async function pinWidths(font: PDFFont): Promise<void> {
	const widths = new Map<number, number>();
	for (const codePoint of font.getCharacterSet()) {
		const char = String.fromCodePoint(codePoint);
		const code = parseInt(font.encodeText(char).toString().slice(1, -1), 16);
		if (code >= 32 && code <= 255) widths.set(code, round(font.widthOfTextAtSize(char, 1000), 2));
	}
	await font.embed();
	const dict = font.doc.context.lookup(font.ref, PDFDict);
	const codes = Array.from({ length: 224 }, (_, i) => i + 32);
	dict.set(PDFName.of('FirstChar'), PDFNumber.of(32));
	dict.set(PDFName.of('LastChar'), PDFNumber.of(255));
	dict.set(PDFName.of('Widths'), font.doc.context.obj(codes.map((code) => widths.get(code) ?? 0)));
}

export interface Searchable {
	bytes: Uint8Array;
	/** Characters left out of the text layer because the font can't show them. */
	dropped: string[];
}

/**
 * A copy of the PDF with a text layer on each page that was read (`index` is 0-based).
 * Everything else, including pages that weren't read, stays as it was.
 */
export async function searchablePdf(
	bytes: Uint8Array,
	results: { index: number; page: OcrPage }[],
): Promise<Searchable> {
	const doc = await loadPdf(bytes);
	const font = await embedFont(doc, LAYER_FONT);
	const dropped = new Set<string>();
	for (const { index, page } of results) {
		const target = doc.getPage(index);
		const frame = pageFrame(target);
		const words = placeWords(page, viewSize(frame).height);
		for (const char of addTextLayer(target, font, words, frame)) dropped.add(char);
	}
	await pinWidths(font);
	return { bytes: await doc.save(), dropped: [...dropped] };
}

export interface ImageSource {
	/** A JPEG or PNG, embedded as it is (JPEG metadata is removed). */
	bytes: Uint8Array;
	/** Pixels per inch: sets the page size (see `pageDpi`). */
	dpi: number;
	/** What Tesseract read, if it got to this image; its `scale` is relative to the page. */
	page?: OcrPage;
	/** For error messages. */
	name?: string;
}

/**
 * A PDF with one page per image, the size of the image at its resolution, with the text
 * read from it as an invisible layer. Photos are turned the right way up (EXIF orientation),
 * as they were when read.
 */
export async function imagesPdf(images: ImageSource[]): Promise<Searchable> {
	if (!images.length) throw new Error('Add at least one image.');
	const doc = await createPdf();
	const font = await embedFont(doc, LAYER_FONT);
	const dropped = new Set<string>();
	for (const [i, image] of images.entries()) {
		try {
			const kind = imageKind(image.bytes);
			if (!kind) throw new Error('only JPEG and PNG images can go into the PDF as they are.');
			let bytes = image.bytes;
			let orientation = 1;
			if (kind === 'jpeg') ({ bytes, orientation } = prepareJpeg(bytes));
			else orientation = pngOrientation(bytes);
			const embedded = kind === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
			const [width, height] = displaySize(embedded.width, embedded.height, orientation);
			const box = { x: 0, y: 0, width: (width * 72) / image.dpi, height: (height * 72) / image.dpi };
			const page = doc.addPage([box.width, box.height]);
			const name = page.node.newXObject('Image', embedded.ref);
			page.pushOperators(
				pushGraphicsState(),
				concatTransformationMatrix(...orientationMatrix(orientation, box)),
				drawObject(name),
				popGraphicsState(),
			);
			if (image.page) {
				for (const char of addTextLayer(page, font, placeWords(image.page, box.height))) dropped.add(char);
			}
		} catch (err) {
			const label = image.name ? `“${image.name}”` : `Image ${i + 1}`;
			throw new Error(`${label} couldn't be added to the PDF: ${(err as Error).message}`);
		}
	}
	await pinWidths(font);
	return { bytes: await doc.save(), dropped: [...dropped] };
}

/** e.g. "2 characters aren't in the PDF's text layer (ŁŐ) …" — or '' when nothing was left out. */
export function describeDropped(dropped: string[]): string {
	if (!dropped.length) return '';
	const shown = dropped
		.slice(0, 8)
		.map((c) => (/\s/.test(c) ? `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` : c))
		.join(' ');
	return `The PDF's built-in fonts only cover Western European characters, so ${dropped.length === 1 ? 'one character was' : `${dropped.length} characters were`} left out of its text layer (${shown}${dropped.length > 8 ? ' …' : ''}). The plain text keeps them.`;
}

// ----- Choosing what to read -----

/** Fewest letters and digits for a PDF page to count as already having text. */
export const TEXT_MIN = 20;

/** Letters and digits in a page's text, for `planPages`. */
export function textAmount(text: string): number {
	return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}

export interface PagePlan {
	/** Pages to read, 0-based. */
	read: number[];
	/** Pages left as they are because they already have text. */
	skip: number[];
}

/** Which of the `selected` pages to read, given each page's `textAmount`. */
export function planPages(selected: number[], amounts: number[], skipText: boolean): PagePlan {
	const hasText = (i: number) => (amounts[i] ?? 0) >= TEXT_MIN;
	return {
		read: selected.filter((i) => !skipText || !hasText(i)),
		skip: skipText ? selected.filter(hasText) : [],
	};
}

/** e.g. "Reads 8 pages. Skips pages 2, 5, which already have text." */
export function describePlan(plan: PagePlan, pageCount: number): string {
	const { read, skip } = plan;
	const reads = !read.length
		? 'Nothing to read'
		: read.length === pageCount
			? `Reads all ${pages(pageCount)}`
			: `Reads ${pages(read.length)}`;
	if (!skip.length) return `${reads}.`;
	const skips =
		skip.length === 1
			? `${describePages(skip)}, which already has`
			: `${describePages(skip)}, which already have`;
	return `${reads}. Skips ${skips} text.`;
}

// ----- Page size for images -----

/** A4's long side, in inches. */
const A4_LONG = 841.89 / 72;

/** The pixel density an image declares (JPEG JFIF header, PNG pHYs chunk), in pixels per inch. */
export function imageDensity(bytes: Uint8Array): number | undefined {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const ascii = (at: number, s: string) => [...s].every((c, i) => bytes[at + i] === c.charCodeAt(0));
	if (
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[2] === 0xff &&
		bytes[3] === 0xe0 &&
		ascii(6, 'JFIF\0')
	) {
		if (bytes.length < 18) return undefined;
		const unit = bytes[13];
		const x = view.getUint16(14);
		if (!x || (unit !== 1 && unit !== 2)) return undefined;
		return unit === 1 ? x : x * 2.54;
	}
	if (bytes[0] === 0x89 && ascii(1, 'PNG')) {
		for (let pos = 8; pos + 12 <= bytes.length;) {
			const length = view.getUint32(pos);
			if (ascii(pos + 4, 'IDAT') || ascii(pos + 4, 'IEND')) break;
			if (ascii(pos + 4, 'pHYs') && length >= 9) {
				const x = view.getUint32(pos + 8);
				return bytes[pos + 16] === 1 && x ? x * 0.0254 : undefined;
			}
			pos += 12 + length;
		}
	}
	return undefined;
}

/**
 * Pixels per inch for an image's PDF page: the density the file declares, when that gives a
 * page of a paper-like size (scanners record it), otherwise whatever fits the image on A4
 * (photos and screenshots usually say 72 or nothing). Small images are never enlarged.
 */
export function pageDpi(width: number, height: number, density?: number): number {
	const long = Math.max(width, height);
	if (density && density >= 50 && density <= 2400) {
		const inches = long / density;
		if (inches >= 3 && inches <= 17) return density;
	}
	return Math.max(72, long / A4_LONG);
}

/** Images up to this many pixels are read at twice their size. */
export const SMALL_IMAGE = 3_000_000;

/**
 * The size to read an image at. Screenshots and small photos are doubled: their letters are
 * only a few pixels high, which Tesseract reads far better enlarged.
 */
export const readScale = (width: number, height: number): number => (width * height <= SMALL_IMAGE ? 2 : 1);
