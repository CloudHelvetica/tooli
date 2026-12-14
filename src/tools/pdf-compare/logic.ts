/**
 * Compare two PDFs page by page: pair up their pages (by content or by
 * number), compare each pair's text word by word, and compare renders of
 * the pages pixel by pixel. Pure: works on strings and RGBA arrays, no DOM.
 */
import { computeDiff, type DiffPart } from '../text-diff/logic';

export type { DiffPart };

// ----- Page text -----

/** Page text from pdf.js text items: lines kept, runs of spaces collapsed, blank lines dropped. */
export function pageString(items: { str: string; hasEOL?: boolean }[]): string {
	let text = '';
	for (const item of items) text += item.str + (item.hasEOL ? '\n' : ' ');
	return text
		.split('\n')
		.map((line) => line.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join('\n');
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How alike two pages' words are, 0 to 1 (Jaccard on their sets of words). Two empty pages count as half alike. */
export function similarity(a: string, b: string): number {
	return setSimilarity(new Set(words(a)), new Set(words(b)));
}

function setSimilarity(a: Set<string>, b: Set<string>): number {
	if (!a.size && !b.size) return 0.5;
	if (!a.size || !b.size) return 0;
	let shared = 0;
	const [small, large] = a.size <= b.size ? [a, b] : [b, a];
	for (const word of small) if (large.has(word)) shared++;
	return shared / (a.size + b.size - shared);
}

// ----- Pairing pages -----

export interface PagePair {
	/** 0-based page in the original, or undefined for a page only in the changed PDF. */
	a?: number;
	/** 0-based page in the changed PDF, or undefined for a page only in the original. */
	b?: number;
}

/** Beyond this many page combinations, pages are paired by number. */
const MAX_ALIGN = 4_000_000;

/** Pages this alike (or more) can be paired when aligning by content. */
export const MATCH_THRESHOLD = 0.2;

/**
 * Pair the pages of two documents. "number" pairs page 1 with page 1 and so
 * on; "content" finds the best in-order alignment of pages by their text,
 * so inserted and deleted pages show up as such instead of shifting every
 * later page.
 */
export function pairPages(a: string[], b: string[], mode: 'content' | 'number'): PagePair[] {
	if (mode === 'number') {
		return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({
			a: i < a.length ? i : undefined,
			b: i < b.length ? i : undefined,
		}));
	}
	const n = a.length;
	const m = b.length;
	const setsA = a.map((t) => new Set(words(t)));
	const setsB = b.map((t) => new Set(words(t)));
	// Without text on one side (scans) or with very long documents, pair by number.
	if (!setsA.some((set) => set.size) || !setsB.some((set) => set.size) || n * m > MAX_ALIGN)
		return pairPages(a, b, 'number');
	// Only compare pages within a band around the diagonal, wide enough for the difference in length.
	const band = Math.abs(n - m) + 25;
	const sim = (i: number, j: number) => (Math.abs(i - j) > band ? 0 : setSimilarity(setsA[i]!, setsB[j]!));
	// score[i][j]: best total similarity aligning a[i..] with b[j..].
	const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
	const match = Array.from({ length: n }, () => new Float64Array(m));
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--) {
			const s = sim(i, j);
			match[i]![j] = s;
			const take = s >= MATCH_THRESHOLD ? s + score[i + 1]![j + 1]! : -1;
			score[i]![j] = Math.max(take, score[i + 1]![j]!, score[i]![j + 1]!);
		}
	const pairs: PagePair[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		const s = match[i]![j]!;
		if (s >= MATCH_THRESHOLD && score[i]![j] === s + score[i + 1]![j + 1]!) pairs.push({ a: i++, b: j++ });
		else if (score[i]![j] === score[i + 1]![j]) pairs.push({ a: i++ });
		else pairs.push({ b: j++ });
	}
	while (i < n) pairs.push({ a: i++ });
	while (j < m) pairs.push({ b: j++ });
	return pairs;
}

// ----- Text differences -----

export interface TextComparison {
	parts: DiffPart[];
	/** Words inserted where nothing was removed. */
	added: number;
	/** Words removed where nothing was inserted. */
	removed: number;
	/** Places where words were replaced by others. */
	changed: number;
	identical: boolean;
	/** "words", or "lines" when the page was too different to compare word by word. */
	unit: 'words' | 'lines';
}

const countWords = (text: string) => text.match(/\S+/g)?.length ?? 0;

/** Word-by-word differences between two pages' text. */
export function compareText(a: string, b: string): TextComparison {
	let unit: TextComparison['unit'] = 'words';
	let parts: DiffPart[];
	try {
		parts = computeDiff(a, b, 'words').parts;
	} catch {
		// Too large and too different to compare word by word in time.
		unit = 'lines';
		parts = computeDiff(a, b, 'lines').parts;
	}
	const count = unit === 'words' ? countWords : (text: string) => text.split('\n').filter(Boolean).length;
	const result: TextComparison = { parts, added: 0, removed: 0, changed: 0, identical: true, unit };
	for (let k = 0; k < parts.length; k++) {
		const part = parts[k]!;
		if (part.type === 'same') continue;
		result.identical = false;
		const next = parts[k + 1];
		// A removal followed by an addition (or the other way round) is one change.
		if (next && next.type !== 'same' && next.type !== part.type) {
			result.changed++;
			k++;
		} else if (part.type === 'add') result.added += count(part.value);
		else result.removed += count(part.value);
	}
	// Whitespace-only differences aren't worth reporting.
	if (!result.added && !result.removed && !result.changed) result.identical = true;
	return result;
}

/** e.g. "2 changes, 5 words added, 1 word removed". */
export function describeText(text: TextComparison): string {
	if (text.identical) return 'Same text';
	const unit = text.unit === 'words' ? 'word' : 'line';
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const parts: string[] = [];
	if (text.changed) parts.push(plural(text.changed, 'change'));
	if (text.added) parts.push(`${plural(text.added, unit)} added`);
	if (text.removed) parts.push(`${plural(text.removed, unit)} removed`);
	return parts.join(', ');
}

// ----- Pixel differences -----

export interface Bitmap {
	width: number;
	height: number;
	/** RGBA, 4 bytes per pixel. */
	data: Uint8Array | Uint8ClampedArray;
}

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface PixelDiff {
	width: number;
	height: number;
	/** 0: same, 1: ink only in the original, 2: ink only in the changed page, 3: both, but different. */
	mask: Uint8Array;
	/** Pixels that differ. */
	count: number;
	/** Share of the pixels that differ, 0 to 1. */
	ratio: number;
	/** Areas that differ, in pixels. */
	boxes: Box[];
}

/** Channel difference below this counts as the same (anti-aliasing, colour rounding). */
export const PIXEL_THRESHOLD = 40;
const INK = 220;

/**
 * Compare two renders, aligned at their top-left corners. Where one is
 * smaller, the missing area counts as white paper.
 */
export function pixelDiff(a: Bitmap, b: Bitmap, threshold = PIXEL_THRESHOLD, cell = 12): PixelDiff {
	const width = Math.max(a.width, b.width);
	const height = Math.max(a.height, b.height);
	const pa = onWhite(a, width, height);
	const pb = onWhite(b, width, height);
	const mask = new Uint8Array(width * height);
	let count = 0;
	for (let p = 0, i = 0; p < mask.length; p++, i += 3) {
		const d = Math.max(
			Math.abs(pa[i]! - pb[i]!),
			Math.abs(pa[i + 1]! - pb[i + 1]!),
			Math.abs(pa[i + 2]! - pb[i + 2]!),
		);
		if (d <= threshold) continue;
		const inkA = Math.min(pa[i]!, pa[i + 1]!, pa[i + 2]!) < INK;
		const inkB = Math.min(pb[i]!, pb[i + 1]!, pb[i + 2]!) < INK;
		mask[p] = inkA && !inkB ? 1 : inkB && !inkA ? 2 : 3;
		count++;
	}
	return {
		width,
		height,
		mask,
		count,
		ratio: width * height ? count / (width * height) : 0,
		boxes: diffBoxes(mask, width, height, cell),
	};
}

/** RGB of a bitmap laid on white paper, padded with white to `width` × `height`. */
function onWhite(img: Bitmap, width: number, height: number): Uint8Array {
	const out = new Uint8Array(width * height * 3).fill(255);
	const w = Math.min(img.width, width);
	const h = Math.min(img.height, height);
	for (let y = 0; y < h; y++)
		for (let x = 0, i = y * img.width * 4, o = y * width * 3; x < w; x++, i += 4, o += 3) {
			const alpha = img.data[i + 3]!;
			if (alpha === 255) {
				out[o] = img.data[i]!;
				out[o + 1] = img.data[i + 1]!;
				out[o + 2] = img.data[i + 2]!;
			} else if (alpha) {
				// Transparent areas are paper.
				const k = alpha / 255;
				for (let c = 0; c < 3; c++) out[o + c] = Math.round(img.data[i + c]! * k + 255 * (1 - k));
			}
		}
	return out;
}

/** Group differing pixels into boxes: cells of `cell` pixels with a difference, joined with their neighbours. */
export function diffBoxes(mask: Uint8Array, width: number, height: number, cell = 12): Box[] {
	const cols = Math.ceil(width / cell);
	const rows = Math.ceil(height / cell);
	const hit = new Uint8Array(cols * rows);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			if (mask[y * width + x]) hit[Math.floor(y / cell) * cols + Math.floor(x / cell)] = 1;
	const seen = new Uint8Array(cols * rows);
	const boxes: Box[] = [];
	for (let start = 0; start < hit.length; start++) {
		if (!hit[start] || seen[start]) continue;
		let [minC, minR, maxC, maxR] = [cols, rows, -1, -1];
		const stack = [start];
		seen[start] = 1;
		while (stack.length) {
			const k = stack.pop()!;
			const c = k % cols;
			const r = Math.floor(k / cols);
			minC = Math.min(minC, c);
			maxC = Math.max(maxC, c);
			minR = Math.min(minR, r);
			maxR = Math.max(maxR, r);
			// Neighbours, diagonals included, so a changed word becomes one box.
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const nc = c + dc;
					const nr = r + dr;
					if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
					const nk = nr * cols + nc;
					if (hit[nk] && !seen[nk]) {
						seen[nk] = 1;
						stack.push(nk);
					}
				}
		}
		const x = minC * cell;
		const y = minR * cell;
		boxes.push({
			x,
			y,
			width: Math.min(width, (maxC + 1) * cell) - x,
			height: Math.min(height, (maxR + 1) * cell) - y,
		});
	}
	return boxes.sort((p, q) => p.y - q.y || p.x - q.x);
}

/** Tints for the overlay: removed (only in the original), added (only in the changed page), changed. */
export const TINTS = {
	removed: [220, 38, 38],
	added: [22, 163, 74],
	changed: [217, 119, 6],
} as const;

/**
 * One picture of both pages: the changed page, faded, with differing pixels
 * tinted red (only in the original), green (only in the changed page) or
 * amber (changed).
 */
export function overlay(a: Bitmap, b: Bitmap, diff: PixelDiff, fade = 0.72): Uint8ClampedArray<ArrayBuffer> {
	const { width, height, mask } = diff;
	const out = new Uint8ClampedArray(width * height * 4);
	const tints = [undefined, TINTS.removed, TINTS.added, TINTS.changed];
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const p = y * width + x;
			const o = p * 4;
			const tint = tints[mask[p]!];
			if (tint) {
				out.set(tint, o);
			} else {
				// Unchanged: show the page, washed out so the changes stand out.
				const src = x < b.width && y < b.height ? b : x < a.width && y < a.height ? a : undefined;
				const i = src ? (y * src.width + x) * 4 : -1;
				for (let c = 0; c < 3; c++) {
					const v = src ? src.data[i + c]! : 255;
					out[o + c] = v + (255 - v) * fade;
				}
			}
			out[o + 3] = 255;
		}
	return out;
}

// ----- Summary -----

export interface PairResult {
	pair: PagePair;
	text?: TextComparison;
	/** Share of pixels that differ, once the pages have been rendered and compared. */
	visual?: number;
	/** The pages' sizes differ (points, as displayed). */
	sizeChanged?: boolean;
}

/** Whether a pair differs, as far as is known. */
export function isChanged(result: PairResult): boolean {
	const { pair } = result;
	if (pair.a === undefined || pair.b === undefined) return true;
	return Boolean(result.sizeChanged || (result.text && !result.text.identical) || (result.visual ?? 0) > 0);
}

/** e.g. "Page 3 → 4", "Page 5 (removed)", "New page 6". */
export function pairLabel(pair: PagePair): string {
	if (pair.a === undefined) return `Page ${pair.b! + 1} (added)`;
	if (pair.b === undefined) return `Page ${pair.a + 1} (removed)`;
	return pair.a === pair.b ? `Page ${pair.a + 1}` : `Page ${pair.a + 1} → ${pair.b + 1}`;
}

/** e.g. "3 of 12 pages differ: 1 changed, 1 added, 1 removed." */
export function describeComparison(results: PairResult[], pending = false): string {
	const added = results.filter((r) => r.pair.a === undefined).length;
	const removed = results.filter((r) => r.pair.b === undefined).length;
	const changed = results.filter(
		(r) => r.pair.a !== undefined && r.pair.b !== undefined && isChanged(r),
	).length;
	const total = added + removed + changed;
	const suffix = pending ? ' so far' : '';
	if (!total) return pending ? 'No differences found so far.' : 'No differences: the PDFs look the same.';
	const parts: string[] = [];
	if (changed) parts.push(`${changed} changed`);
	if (added) parts.push(`${added} added`);
	if (removed) parts.push(`${removed} removed`);
	const pagesText = total === 1 ? '1 page differs' : `${total} pages differ`;
	return `${pagesText}${suffix}: ${parts.join(', ')}.`;
}
