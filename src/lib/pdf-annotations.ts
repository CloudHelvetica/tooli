/**
 * Turn annotations (form fields, comments, stamps) into ordinary page content
 * by drawing their appearance streams, as PDF 2.0 §12.5.5 describes. Pure —
 * works in the browser and in Node tests.
 */
import {
	concatTransformationMatrix,
	drawObject,
	PDFArray,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRef,
	PDFStream,
	popGraphicsState,
	pushGraphicsState,
	type PDFDocument,
	type PDFPage,
} from 'pdf-lib';

type Matrix = [number, number, number, number, number, number];

const HIDDEN = 1 << 1;
const NO_VIEW = 1 << 5;

function numbers(value: unknown, length: number): number[] | undefined {
	if (!(value instanceof PDFArray) || value.size() !== length) return undefined;
	const out = value.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN));
	return out.every(Number.isFinite) ? out : undefined;
}

/**
 * The matrix that draws a form XObject with bounding box `bbox` and matrix
 * `matrix` so that it fills `rect` (Algorithm 8.1 of the PDF specification).
 */
export function appearanceMatrix(
	rect: number[],
	bbox: number[],
	matrix: Matrix = [1, 0, 0, 1, 0, 0],
): Matrix | undefined {
	const [a, b, c, d, e, f] = matrix;
	const corners = [
		[bbox[0]!, bbox[1]!],
		[bbox[2]!, bbox[1]!],
		[bbox[0]!, bbox[3]!],
		[bbox[2]!, bbox[3]!],
	].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f]);
	const xs = corners.map((p) => p[0]!);
	const ys = corners.map((p) => p[1]!);
	const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	const left = Math.min(rect[0]!, rect[2]!);
	const bottom = Math.min(rect[1]!, rect[3]!);
	const width = Math.abs(rect[2]! - rect[0]!);
	const height = Math.abs(rect[3]! - rect[1]!);
	if (maxX - minX <= 0 || maxY - minY <= 0 || width <= 0 || height <= 0) return undefined;
	const sx = width / (maxX - minX);
	const sy = height / (maxY - minY);
	return [sx, 0, 0, sy, left - minX * sx, bottom - minY * sy];
}

/** The pages each annotation is on, by its reference tag ("12 0 R"). */
export function annotationPages(doc: PDFDocument): Map<string, PDFPage> {
	const out = new Map<string, PDFPage>();
	for (const page of doc.getPages()) {
		const annots = page.node.lookup(PDFName.of('Annots'));
		if (!(annots instanceof PDFArray)) continue;
		for (const item of annots.asArray()) if (item instanceof PDFRef) out.set(item.tag, page);
	}
	return out;
}

/** The appearance stream a viewer shows for an annotation, if it has one. */
function normalAppearance(doc: PDFDocument, annot: PDFDict): PDFRef | undefined {
	const ap = doc.context.lookup(annot.get(PDFName.of('AP')));
	if (!(ap instanceof PDFDict)) return undefined;
	let normal = ap.get(PDFName.of('N'));
	const resolved = doc.context.lookup(normal);
	if (resolved instanceof PDFDict && !(resolved instanceof PDFStream)) {
		// Check boxes and radio buttons have one appearance per state; /AS picks it.
		const state = annot.get(PDFName.of('AS'));
		normal = state instanceof PDFName ? resolved.get(state) : undefined;
	}
	return normal instanceof PDFRef && doc.context.lookup(normal) instanceof PDFStream ? normal : undefined;
}

/**
 * Draw an annotation's normal appearance onto its page's content. Returns
 * false (drawing nothing) when it is hidden or has no appearance. The
 * annotation itself is left in place: remove it from the page afterwards.
 */
export function bakeAppearance(doc: PDFDocument, page: PDFPage, annot: PDFDict): boolean {
	const flags = doc.context.lookup(annot.get(PDFName.of('F')));
	const f = flags instanceof PDFNumber ? flags.asNumber() : 0;
	if (f & (HIDDEN | NO_VIEW)) return false;
	const ref = normalAppearance(doc, annot);
	const rect = numbers(doc.context.lookup(annot.get(PDFName.of('Rect'))), 4);
	if (!ref || !rect) return false;
	const stream = doc.context.lookup(ref, PDFStream);
	const bbox = numbers(doc.context.lookup(stream.dict.get(PDFName.of('BBox'))), 4);
	if (!bbox) return false;
	const matrix = numbers(doc.context.lookup(stream.dict.get(PDFName.of('Matrix'))), 6) as Matrix | undefined;
	const placement = appearanceMatrix(rect, bbox, matrix);
	if (!placement) return false;
	// Appearance streams are form XObjects, but some writers leave out the type.
	stream.dict.set(PDFName.of('Type'), PDFName.of('XObject'));
	stream.dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
	const name = page.node.newXObject('Baked', ref);
	page.pushOperators(
		pushGraphicsState(),
		concatTransformationMatrix(...placement),
		drawObject(name),
		popGraphicsState(),
	);
	return true;
}
