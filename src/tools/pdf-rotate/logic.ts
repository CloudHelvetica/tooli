/** Rotate PDF pages. Pure: works on bytes, no DOM. */
import { degrees } from 'pdf-lib';
import { describePages, loadPdf, pages, parsePageRanges } from '~/lib/pdf';

export type Angle = 90 | 180 | 270;

/** Normalise any angle to 0, 90, 180 or 270 (rounding odd values to the nearest quarter turn). */
export function normalizeAngle(angle: number): number {
	return (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
}

/** Which pages (0-based, unique, ascending) a page list selects; empty text means every page. */
export function selectPages(text: string, pageCount: number): number[] {
	const { pages: list } = parsePageRanges(text, pageCount);
	if (!list.length) return Array.from({ length: pageCount }, (_, i) => i);
	return [...new Set(list)].sort((a, b) => a - b);
}

const ANGLE_NAMES: Record<Angle, string> = { 90: '90° clockwise', 180: '180°', 270: '90° anticlockwise' };

/** e.g. "Turns pages 1–3 by 90° clockwise." */
export function describeRotation(selected: number[], pageCount: number, angle: Angle): string {
	const which = selected.length === pageCount ? `all ${pages(pageCount)}` : describePages(selected);
	return `Turns ${which} by ${ANGLE_NAMES[angle]}.`;
}

/**
 * Add `angle` (clockwise) to the rotation of the selected pages and save.
 * Everything else in the document is kept as it was.
 */
export async function rotatePdf(bytes: Uint8Array, selected: number[], angle: Angle): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	for (const index of selected) {
		const page = doc.getPage(index);
		page.setRotation(degrees(normalizeAngle(page.getRotation().angle + angle)));
	}
	return doc.save();
}
