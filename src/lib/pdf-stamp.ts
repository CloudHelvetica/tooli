/**
 * Draw text on PDF pages so it sits where the reader sees it: on the page as
 * displayed, after its /Rotate and inside its CropBox. Used by the page-number
 * and watermark tools. Pure — works in the browser and in Node tests.
 *
 * "View" coordinates are points from the bottom-left corner of the page as
 * displayed, y up. pdf-lib draws in the page's own (user) space, so every
 * position goes through `toUserSpace` and text is turned with the page.
 */
import {
	degrees,
	rgb,
	StandardFonts,
	type PDFDocument,
	type PDFFont,
	type PDFImage,
	type PDFPage,
} from 'pdf-lib';

export type Rotation = 0 | 90 | 180 | 270;

export interface PageFrame {
	/** The visible area (CropBox within MediaBox) in user space. */
	x: number;
	y: number;
	width: number;
	height: number;
	/** Clockwise rotation applied when the page is displayed. */
	rotation: Rotation;
}

export interface Size {
	width: number;
	height: number;
}

/** Any angle as 0, 90, 180 or 270 (odd values round to the nearest quarter turn). */
export function quarterTurn(angle: number): Rotation {
	return ((((Math.round(angle / 90) * 90) % 360) + 360) % 360) as Rotation;
}

/** The visible box of a page and how it is turned. */
export function pageFrame(page: PDFPage): PageFrame {
	const media = page.getMediaBox();
	const crop = page.getCropBox();
	// Viewers show the part of the CropBox that lies within the MediaBox.
	const x = Math.max(media.x, crop.x);
	const y = Math.max(media.y, crop.y);
	const right = Math.min(media.x + media.width, crop.x + crop.width);
	const top = Math.min(media.y + media.height, crop.y + crop.height);
	const visible = right > x && top > y;
	return {
		...(visible ? { x, y, width: right - x, height: top - y } : media),
		rotation: quarterTurn(page.getRotation().angle),
	};
}

/** Page size as displayed. */
export function viewSize(frame: PageFrame): Size {
	const turned = frame.rotation === 90 || frame.rotation === 270;
	return turned ? { width: frame.height, height: frame.width } : { width: frame.width, height: frame.height };
}

/** Map a point on the displayed page to the page's user space. */
export function toUserSpace(frame: PageFrame, vx: number, vy: number): { x: number; y: number } {
	const { x, y, width: w, height: h } = frame;
	switch (frame.rotation) {
		case 0:
			return { x: x + vx, y: y + vy };
		case 90:
			return { x: x + w - vy, y: y + vx };
		case 180:
			return { x: x + w - vx, y: y + h - vy };
		case 270:
			return { x: x + vy, y: y + h - vx };
	}
}

/** Map a point in the page's user space to the displayed page (the inverse of `toUserSpace`). */
export function toViewSpace(frame: PageFrame, ux: number, uy: number): { x: number; y: number } {
	const { width: w, height: h } = frame;
	const u = ux - frame.x;
	const v = uy - frame.y;
	switch (frame.rotation) {
		case 0:
			return { x: u, y: v };
		case 90:
			return { x: v, y: w - u };
		case 180:
			return { x: w - u, y: h - v };
		case 270:
			return { x: h - v, y: u };
	}
}

/** A box on the displayed page as fractions of its size, measured from the top left. */
export interface PageBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Where a user-space rectangle [x1, y1, x2, y2] appears on the displayed page, as a `PageBox`. */
export function rectToPageBox(frame: PageFrame, rect: [number, number, number, number]): PageBox {
	const a = toViewSpace(frame, rect[0], rect[1]);
	const b = toViewSpace(frame, rect[2], rect[3]);
	const view = viewSize(frame);
	const left = Math.min(a.x, b.x);
	const top = Math.max(a.y, b.y);
	return {
		x: left / view.width,
		y: (view.height - top) / view.height,
		width: Math.abs(a.x - b.x) / view.width,
		height: Math.abs(a.y - b.y) / view.height,
	};
}

export const FONTS = {
	helvetica: { label: 'Helvetica', font: StandardFonts.Helvetica },
	'helvetica-bold': { label: 'Helvetica Bold', font: StandardFonts.HelveticaBold },
	times: { label: 'Times', font: StandardFonts.TimesRoman },
	'times-bold': { label: 'Times Bold', font: StandardFonts.TimesRomanBold },
	courier: { label: 'Courier', font: StandardFonts.Courier },
} as const;
export type FontId = keyof typeof FONTS;

export function isFontId(value: string): value is FontId {
	return Object.hasOwn(FONTS, value);
}

/** Embed one of the standard PDF fonts (nothing is added to the file but a small reference). */
export function embedFont(doc: PDFDocument, id: FontId): Promise<PDFFont> {
	return doc.embedFont(FONTS[id].font);
}

/**
 * Characters in `text` that the standard fonts can't draw (they cover Western
 * European scripts only), each listed once in the order they appear.
 */
export function unsupportedCharacters(font: PDFFont, text: string): string[] {
	const supported = new Set(font.getCharacterSet());
	const missing = new Set<string>();
	for (const char of text) {
		if (!supported.has(char.codePointAt(0)!)) missing.add(char);
	}
	return [...missing];
}

/** Throw a readable error when `text` can't be drawn with the standard fonts. */
export function assertDrawable(font: PDFFont, text: string, what = 'The text'): void {
	const missing = unsupportedCharacters(font, text);
	if (!missing.length) return;
	const shown = missing
		.slice(0, 5)
		.map((c) => (/\s/.test(c) ? `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` : c))
		.join(' ');
	throw new Error(
		`${what} has characters the built-in PDF fonts can't show (${shown}${missing.length > 5 ? ' …' : ''}). Use Latin letters, digits and common punctuation.`,
	);
}

/** "#1a2b3c" or "#abc" → pdf-lib colour. Anything else is black. */
export function hexColor(hex: string): ReturnType<typeof rgb> {
	let m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1];
	const short = /^#?([0-9a-f]{3})$/i.exec(hex.trim())?.[1];
	if (!m && short) m = [...short].map((c) => c + c).join('');
	if (!m) return rgb(0, 0, 0);
	const n = parseInt(m, 16);
	return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export interface TextStyle {
	font: PDFFont;
	size: number;
	color: ReturnType<typeof rgb>;
	opacity?: number;
}

/**
 * Draw one line of text on the page as displayed. (vx, vy) is the start of the
 * baseline in view coordinates; `angle` turns the text anticlockwise, in degrees,
 * around that point.
 */
export function drawViewText(
	page: PDFPage,
	frame: PageFrame,
	text: string,
	vx: number,
	vy: number,
	style: TextStyle,
	angle = 0,
): void {
	const { x, y } = toUserSpace(frame, vx, vy);
	page.drawText(text, {
		x,
		y,
		font: style.font,
		size: style.size,
		color: style.color,
		opacity: style.opacity,
		// The viewer turns the page clockwise by its rotation; turning the text
		// anticlockwise by the same amount keeps it upright.
		rotate: degrees(frame.rotation + angle),
	});
}

/**
 * Draw an image upright on the page as displayed, its bottom-left corner at
 * (vx, vy) in view coordinates, `width` × `height` points as displayed.
 */
export function drawViewImage(
	page: PDFPage,
	frame: PageFrame,
	image: PDFImage,
	vx: number,
	vy: number,
	width: number,
	height: number,
): void {
	const { x, y } = toUserSpace(frame, vx, vy);
	page.drawImage(image, { x, y, width, height, rotate: degrees(frame.rotation) });
}
