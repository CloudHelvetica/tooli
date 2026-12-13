/**
 * Redact PDF: where to put boxes, and how to rebuild the document so the
 * covered content is gone. Pure: works on numbers and bytes, no DOM.
 *
 * Drawing a black rectangle over text hides nothing: the text is still in the
 * file and can be selected, copied or extracted. Here every page that has a
 * box is replaced by a picture of itself with the boxes painted in, so the
 * page's original text, images and drawing commands are no longer in the file.
 */
import { PDFDict, PDFName, type PDFDocument } from 'pdf-lib';
import { loadPdf, pruneUnreachable, removeXmpAndPieceInfo } from '~/lib/pdf';

/** A rectangle on a page as displayed (after its own rotation), as fractions of its width and height from the top left. */
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** The box spanned by two corner points (any order), clipped to the page. */
export function boxFromPoints(ax: number, ay: number, bx: number, by: number): Box {
	const x = clamp(Math.min(ax, bx));
	const y = clamp(Math.min(ay, by));
	return { x, y, w: clamp(Math.max(ax, bx)) - x, h: clamp(Math.max(ay, by)) - y };
}

/**
 * Whole-pixel rectangle covering a box on a `width` × `height` image. Edges are
 * rounded outwards so no partly covered pixel is left showing.
 */
export function boxPixels(
	box: Box,
	width: number,
	height: number,
): { x: number; y: number; w: number; h: number } {
	const x0 = Math.max(0, Math.floor(box.x * width));
	const y0 = Math.max(0, Math.floor(box.y * height));
	const x1 = Math.min(width, Math.ceil((box.x + box.w) * width));
	const y1 = Math.min(height, Math.ceil((box.y + box.h) * height));
	return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** Whether two boxes are the same, give or take rounding. */
export function sameBox(a: Box, b: Box): boolean {
	const near = (p: number, q: number) => Math.abs(p - q) < 1e-4;
	return near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
}

/** A run of text as pdf.js reports it (a `TextItem`). */
export interface TextRun {
	str: string;
	/** Text space → PDF user space: [a, b, c, d, e, f]. */
	transform: number[];
	/** Advance width in user-space units. */
	width: number;
	/** Font height in user-space units. */
	height: number;
}

export interface TextMatch {
	/** Index into the runs. */
	run: number;
	/** UTF-16 offsets into the run's text: [start, end). */
	start: number;
	end: number;
}

const SPACE = /\s/u;

/**
 * Find every occurrence of `query` in a page's text runs, ignoring case and
 * whitespace (so "John Smith" also matches "JohnSmith" and a name broken
 * across two lines). Returns one segment per run a match touches, merged
 * where matches overlap.
 */
export function findText(runs: TextRun[], query: string): TextMatch[] {
	const needle = [...query.toLowerCase()].filter((ch) => !SPACE.test(ch)).join('');
	if (!needle) return [];
	let haystack = '';
	const owners: { run: number; start: number; end: number }[] = [];
	runs.forEach((run, index) => {
		let offset = 0;
		for (const ch of run.str) {
			if (!SPACE.test(ch)) {
				const lower = ch.toLowerCase();
				haystack += lower;
				for (let k = 0; k < lower.length; k++)
					owners.push({ run: index, start: offset, end: offset + ch.length });
			}
			offset += ch.length;
		}
	});

	const segments = new Map<number, [number, number][]>();
	for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
		const span = new Map<number, [number, number]>();
		for (let k = at; k < at + needle.length; k++) {
			const { run, start, end } = owners[k]!;
			const seen = span.get(run);
			span.set(run, seen ? [Math.min(seen[0], start), Math.max(seen[1], end)] : [start, end]);
		}
		for (const [run, range] of span) segments.set(run, [...(segments.get(run) ?? []), range]);
	}

	const matches: TextMatch[] = [];
	for (const [run, ranges] of [...segments].sort((a, b) => a[0] - b[0])) {
		ranges.sort((a, b) => a[0] - b[0]);
		let [start, end] = ranges[0]!;
		for (const [s, e] of ranges.slice(1)) {
			if (s <= end) end = Math.max(end, e);
			else {
				matches.push({ run, start, end });
				[start, end] = [s, e];
			}
		}
		matches.push({ run, start, end });
	}
	return matches;
}

/** Relative width of some text in the run's font; the default counts characters. */
export type Measure = (text: string) => number;
const countChars: Measure = (text) => [...text].length;

/**
 * The box covering part of a text run, with a margin so that ascenders,
 * descenders and rounding are covered. `toView` maps PDF user space to
 * viewport pixels (pdf.js `viewport.convertToViewportPoint` at scale 1);
 * `view` is that viewport's size.
 */
export function segmentBox(
	run: TextRun,
	start: number,
	end: number,
	toView: (x: number, y: number) => number[],
	view: { width: number; height: number },
	measure: Measure = countChars,
): Box | undefined {
	const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = run.transform;
	const along = Math.hypot(a, b);
	const across = Math.hypot(c, d);
	if (!along || !across || !run.str) return undefined;
	const total = measure(run.str) || countChars(run.str);
	const from = (measure(run.str.slice(0, start)) / total) * run.width;
	const to = (measure(run.str.slice(0, end)) / total) * run.width;
	const height = run.height || across;
	const pad = height * 0.12;
	const [ux, uy] = [a / along, b / along];
	const [vx, vy] = [c / across, d / across];
	const corners = [
		[from - pad, -0.3 * height],
		[to + pad, -0.3 * height],
		[from - pad, 1.05 * height],
		[to + pad, 1.05 * height],
	].map(([s, t]) => toView(e + ux * s! + vx * t!, f + uy * s! + vy * t!));
	const xs = corners.map((p) => p[0]! / view.width);
	const ys = corners.map((p) => p[1]! / view.height);
	const box = boxFromPoints(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
	return box.w > 0 && box.h > 0 ? box : undefined;
}

export interface RedactedPage {
	/** 0-based page index. */
	index: number;
	/** The page as displayed, with its boxes already painted black. */
	image: Uint8Array;
	format: 'png' | 'jpeg';
	/** Page size in points as displayed, i.e. after its own rotation. */
	width: number;
	height: number;
}

/** Catalog entries that can repeat or point at page content: dropped from the redacted file. */
const DROPPED_FROM_CATALOG = [
	'Outlines', // bookmarks: their titles often quote the text
	'AcroForm', // form fields keep their values here, not only on the page
	'StructTreeRoot', // accessibility tags: alternative and actual text
	'MarkInfo',
	'OpenAction',
	'AA',
	'Threads',
	'Metadata',
	'PieceInfo',
	'SpiderInfo',
	'Collection',
	'AF',
	'DSS',
	'Perms',
	'Legal',
];

/** Replace a page's content with a single image covering it, and nothing else. */
async function replaceWithImage(doc: PDFDocument, page: RedactedPage): Promise<void> {
	const target = doc.getPage(page.index);
	const image = page.format === 'png' ? await doc.embedPng(page.image) : await doc.embedJpg(page.image);
	const { context } = doc;
	const node = target.node;
	// Keep only the page's place in the page tree; everything else (old content,
	// fonts, images, annotations, thumbnails, tags) goes.
	for (const key of node.keys()) {
		const name = key.decodeText();
		if (name !== 'Type' && name !== 'Parent') node.delete(key);
	}
	const { width, height } = page;
	const box = context.obj([0, 0, width, height]);
	node.set(PDFName.of('MediaBox'), box);
	// Set explicitly so nothing is inherited from the page tree.
	node.set(PDFName.of('CropBox'), box);
	node.set(PDFName.of('Rotate'), context.obj(0));
	node.set(PDFName.of('Resources'), context.obj({ XObject: { Im0: image.ref } }));
	const draw = context.flateStream(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);
	node.set(PDFName.of('Contents'), context.register(draw));
}

/**
 * Build the redacted PDF: the listed pages become images, other pages are kept
 * as they are, and everything that could repeat page content elsewhere in the
 * file is removed (document properties, XMP, bookmarks, form data, tags,
 * attachments, scripts and leftovers from earlier edits).
 */
export async function redactPdf(bytes: Uint8Array, redacted: RedactedPage[]): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	const count = doc.getPageCount();
	for (const page of redacted) {
		if (!Number.isInteger(page.index) || page.index < 0 || page.index >= count)
			throw new Error(`Page ${page.index + 1} doesn't exist.`);
		await replaceWithImage(doc, page);
	}

	const { context, catalog } = doc;
	for (const key of DROPPED_FROM_CATALOG) catalog.delete(PDFName.of(key));
	// Named destinations are just page positions; attachments and scripts go.
	const names = catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
	const dests = names?.get(PDFName.of('Dests'));
	if (dests) catalog.set(PDFName.of('Names'), context.obj({ Dests: dests }));
	else catalog.delete(PDFName.of('Names'));
	delete context.trailerInfo.Info;
	removeXmpAndPieceInfo(context);

	await doc.flush();
	pruneUnreachable(context);
	return doc.save();
}

/** "3 boxes on 2 pages", "1 box on page 4". */
export function describeBoxes(counts: number[]): string {
	const pagesWithBoxes = counts.flatMap((n, i) => (n ? [i] : []));
	const total = counts.reduce((a, b) => a + b, 0);
	if (!total) return 'No boxes yet.';
	const boxes = `${total} box${total === 1 ? '' : 'es'}`;
	return pagesWithBoxes.length === 1
		? `${boxes} on page ${pagesWithBoxes[0]! + 1}`
		: `${boxes} on ${pagesWithBoxes.length} pages`;
}
