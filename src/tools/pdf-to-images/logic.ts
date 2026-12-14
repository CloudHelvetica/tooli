/** PDF to Images: plan output sizes and names. Pure, no DOM. */
import { describePages, pages } from '~/lib/pdf-pages';
import { fitScale } from '~/lib/pdf-render';
import { concatBytes, crc32 } from '~/lib/zip';

export const RESOLUTIONS = [72, 96, 150, 200, 300, 600] as const;

export const FORMATS = {
	png: { mime: 'image/png', ext: 'png', label: 'PNG' },
	jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
} as const;
export type ImageFormat = keyof typeof FORMATS;

export interface PageBox {
	/** Points, as displayed. */
	width: number;
	height: number;
}

export interface ImagePlan {
	width: number;
	height: number;
	/** The resolution actually used: lower than asked when the page is too big. */
	dpi: number;
	/** The CSS-pixels-per-point scale to render at. */
	scale: number;
}

/** Pixel size of a page rendered at `dpi`, lowered to stay within the browser's canvas limits. */
export function planImage(
	page: PageBox,
	dpi: number,
	limits?: { maxPixels?: number; maxSide?: number },
): ImagePlan {
	const scale = fitScale(page.width, page.height, dpi / 72, limits);
	return {
		width: Math.max(1, Math.ceil(page.width * scale)),
		height: Math.max(1, Math.ceil(page.height * scale)),
		dpi: Math.round(scale * 72),
		scale,
	};
}

/** Which pages to export: the listed ones once each, in order, or every page. */
export function exportList(listed: number[], pageCount: number): number[] {
	if (!listed.length) return Array.from({ length: pageCount }, (_, i) => i);
	return [...new Set(listed)];
}

/** "report-page-03.png": page numbers are padded so files sort in order. */
export function imageName(base: string, index: number, pageCount: number, format: ImageFormat): string {
	const width = String(pageCount).length;
	return `${base || 'document'}-page-${String(index + 1).padStart(width, '0')}.${FORMATS[format].ext}`;
}

/** e.g. "3 PNG images, 1240 × 1754 px" plus a note about pages that had to be made smaller. */
export function describeExport(boxes: PageBox[], list: number[], dpi: number, format: ImageFormat): string {
	const plans = list.map((i) => planImage(boxes[i]!, dpi));
	const sizes = new Set(plans.map((p) => `${p.width} × ${p.height} px`));
	const count =
		list.length === 1 ? `1 ${FORMATS[format].label} image` : `${list.length} ${FORMATS[format].label} images`;
	let text = `${count}, ${sizes.size === 1 ? [...sizes][0] : `up to ${largest(plans)}`}`;
	const capped = list.filter((_, i) => plans[i]!.dpi < dpi);
	if (capped.length === 1) {
		text += `\n${capitalize(describePages(capped))} is too big for ${dpi} DPI in a browser, so it is saved at ${planImage(boxes[capped[0]!]!, dpi).dpi} DPI.`;
	} else if (capped.length) {
		const lowest = Math.min(...capped.map((i) => planImage(boxes[i]!, dpi).dpi));
		const which = capped.length === list.length ? `all ${pages(capped.length)}` : describePages(capped);
		text += `\n${capitalize(which)} are too big for ${dpi} DPI in a browser, so they are saved at lower resolutions (as low as ${lowest} DPI).`;
	}
	return text;
}

const capitalize = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

function largest(plans: ImagePlan[]): string {
	const big = plans.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
	return `${big.width} × ${big.height} px`;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Record the resolution in the image, so it prints at the page's real size:
 * a pHYs chunk after a PNG's header, or the density fields of a JPEG's JFIF
 * header (added if missing). Returns the bytes unchanged if they aren't a
 * PNG or JPEG.
 */
export function setImageDpi(bytes: Uint8Array, format: ImageFormat, dpi: number): Uint8Array {
	const density = Math.max(1, Math.round(dpi));
	if (format === 'png') {
		if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return bytes;
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const afterHeader = 8 + 12 + view.getUint32(8);
		const chunk = new Uint8Array(21);
		const out = new DataView(chunk.buffer);
		out.setUint32(0, 9);
		chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
		const perMetre = Math.round(density / 0.0254);
		out.setUint32(8, perMetre);
		out.setUint32(12, perMetre);
		chunk[16] = 1; // unit: metre
		out.setUint32(17, crc32(chunk.subarray(4, 17)));
		return concatBytes([bytes.subarray(0, afterHeader), chunk, bytes.subarray(afterHeader)]);
	}
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
	const jfif =
		bytes[2] === 0xff && bytes[3] === 0xe0 && String.fromCharCode(...bytes.subarray(6, 11)) === 'JFIF\0';
	const out = jfif
		? bytes.slice()
		: concatBytes([
				bytes.subarray(0, 2),
				new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0]),
				bytes.subarray(2),
			]);
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	out[13] = 1; // units: dots per inch
	view.setUint16(14, Math.min(density, 0xffff));
	view.setUint16(16, Math.min(density, 0xffff));
	return out;
}
