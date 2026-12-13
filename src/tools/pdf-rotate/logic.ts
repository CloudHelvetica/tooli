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

/**
 * How far to turn each page, clockwise: `angle` for the `selected` pages, plus
 * any quarter turns added to single pages (`turns`, indexed by page).
 */
export function pageAngles(
	pageCount: number,
	selected: number[],
	angle: number,
	turns: number[] = [],
): number[] {
	const chosen = new Set(selected);
	return Array.from({ length: pageCount }, (_, i) =>
		normalizeAngle((chosen.has(i) ? angle : 0) + (turns[i] ?? 0)),
	);
}

const ANGLE_NAMES: Record<Angle, string> = { 90: '90° clockwise', 180: '180°', 270: '90° anticlockwise' };

/** e.g. "Turns pages 1–3 by 90° clockwise and page 5 by 180°." */
export function describeTurns(angles: number[]): string {
	const groups = ([90, 180, 270] as const)
		.map((angle) => ({ angle, list: angles.flatMap((a, i) => (a === angle ? [i] : [])) }))
		.filter((g) => g.list.length);
	if (!groups.length) return 'Nothing to turn yet: every page keeps its orientation.';
	const parts = groups.map(({ angle, list }) => {
		const which = list.length === angles.length ? `all ${pages(list.length)}` : describePages(list);
		return `${which} by ${ANGLE_NAMES[angle]}`;
	});
	const last = parts.pop()!;
	return `Turns ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

/**
 * Add `angles[i]` (clockwise) to the rotation of page i and save. Everything
 * else in the document is kept as it was.
 */
export async function rotatePdf(bytes: Uint8Array, angles: number[]): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	doc.getPages().forEach((page, i) => {
		const angle = normalizeAngle(angles[i] ?? 0);
		if (angle) page.setRotation(degrees(normalizeAngle(page.getRotation().angle + angle)));
	});
	return doc.save();
}
