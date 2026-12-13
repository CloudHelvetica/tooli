/**
 * Images to PDF: page layout maths and PDF assembly. Pure, no DOM — the UI
 * converts formats pdf-lib can't embed (WebP, GIF, AVIF…) to JPEG first.
 */
import { concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import { jpegOrientation, pngOrientation } from '~/lib/exif';
import { createPdf } from '~/lib/pdf';
import { stripMetadata } from '~/lib/image-metadata';

export type PageSize = 'a4' | 'letter' | 'image';
export type PageOrientation = 'auto' | 'portrait' | 'landscape';
export type Margin = 'none' | 'small' | 'large';

export interface Layout {
	size: PageSize;
	orientation: PageOrientation;
	margin: Margin;
}

/** Portrait paper sizes in points (1/72 inch). */
export const PAPER: Record<Exclude<PageSize, 'image'>, [number, number]> = {
	a4: [595.28, 841.89],
	letter: [612, 792],
};
export const MARGINS: Record<Margin, number> = { none: 0, small: 18, large: 36 };

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type ImageKind = 'jpeg' | 'png';

export interface ImageInput {
	bytes: Uint8Array;
	kind: ImageKind;
	/** Used in error messages. */
	name?: string;
}

/** JPEG and PNG can be embedded directly; anything else must be converted first. */
export function imageKind(bytes: Uint8Array): ImageKind | null {
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
	const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (png.every((b, i) => bytes[i] === b)) return 'png';
	return null;
}

/** Size as displayed: EXIF orientations 5–8 turn the image a quarter turn, swapping width and height. */
export function displaySize(width: number, height: number, orientation: number): [number, number] {
	return orientation >= 5 && orientation <= 8 ? [height, width] : [width, height];
}

/** Page size in points for an image of the given display size. */
export function pageSize(layout: Layout, width: number, height: number): [number, number] {
	const margin = MARGINS[layout.margin];
	if (layout.size === 'image') return [width + 2 * margin, height + 2 * margin];
	const [w, h] = PAPER[layout.size];
	const landscape = layout.orientation === 'landscape' || (layout.orientation === 'auto' && width > height);
	return landscape ? [h, w] : [w, h];
}

/** Scale an image to fit inside the page margins (keeping its aspect ratio) and centre it. */
export function fitImage(
	pageWidth: number,
	pageHeight: number,
	width: number,
	height: number,
	margin: number,
): Box {
	const availableWidth = Math.max(pageWidth - 2 * margin, 1);
	const availableHeight = Math.max(pageHeight - 2 * margin, 1);
	const scale = Math.min(availableWidth / width, availableHeight / height);
	const w = width * scale;
	const h = height * scale;
	return { x: (pageWidth - w) / 2, y: (pageHeight - h) / 2, width: w, height: h };
}

/**
 * The transformation matrix [a b c d e f] that draws an image XObject (which
 * PDF paints into the unit square) into `box`, applying the EXIF orientation.
 * `box` is in display terms: for orientations 5–8 its width is the stored height.
 */
export function orientationMatrix(
	orientation: number,
	{ x, y, width: W, height: H }: Box,
): [number, number, number, number, number, number] {
	switch (orientation) {
		case 2:
			return [-W, 0, 0, H, x + W, y];
		case 3:
			return [-W, 0, 0, -H, x + W, y + H];
		case 4:
			return [W, 0, 0, -H, x, y + H];
		case 5:
			return [0, -H, -W, 0, x + W, y + H];
		case 6:
			return [0, -H, W, 0, x, y + H];
		case 7:
			return [0, H, W, 0, x, y];
		case 8:
			return [0, H, -W, 0, x + W, y];
		default:
			return [W, 0, 0, H, x, y];
	}
}

/**
 * Prepare a JPEG for embedding: read its orientation (applied when drawing),
 * then drop its EXIF, XMP and other metadata so camera details and location
 * don't end up inside the PDF. The image data itself is not re-encoded.
 */
export function prepareJpeg(bytes: Uint8Array): { bytes: Uint8Array; orientation: number } {
	const orientation = jpegOrientation(bytes);
	const clean = stripMetadata(bytes, { keepOrientation: false, keepColorProfile: false }).bytes;
	return { bytes: clean, orientation };
}

/** Build a PDF with one image per page. */
export async function imagesToPdf(images: ImageInput[], layout: Layout): Promise<Uint8Array> {
	if (images.length === 0) throw new Error('Add at least one image.');
	const doc = await createPdf();
	for (const [index, input] of images.entries()) {
		try {
			let bytes = input.bytes;
			let orientation = 1;
			if (input.kind === 'jpeg') ({ bytes, orientation } = prepareJpeg(input.bytes));
			else orientation = pngOrientation(input.bytes);
			const image = input.kind === 'jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
			const [width, height] = displaySize(image.width, image.height, orientation);
			const [pageWidth, pageHeight] = pageSize(layout, width, height);
			const box = fitImage(pageWidth, pageHeight, width, height, MARGINS[layout.margin]);
			const page = doc.addPage([pageWidth, pageHeight]);
			const name = page.node.newXObject('Image', image.ref);
			page.pushOperators(
				pushGraphicsState(),
				concatTransformationMatrix(...orientationMatrix(orientation, box)),
				drawObject(name),
				popGraphicsState(),
			);
		} catch (err) {
			const label = input.name ? `"${input.name}"` : `Image ${index + 1}`;
			throw new Error(`${label} couldn't be added: ${(err as Error).message}`);
		}
	}
	return doc.save();
}
