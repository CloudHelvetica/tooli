/**
 * Shared helpers for the PDF tools: loading with friendly errors and a
 * page-range parser. Pure — works in the browser and in Node tests.
 */
import { PDFDocument } from 'pdf-lib';

export const ENCRYPTED_MESSAGE =
	"This PDF is encrypted (password-protected or restricted), so it can't be edited here.";
export const INVALID_MESSAGE = "This doesn't look like a valid PDF.";

/**
 * Load a PDF without letting pdf-lib touch its metadata. Throws an Error with
 * a readable message for encrypted or unreadable files.
 */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
	let doc: PDFDocument;
	try {
		doc = await PDFDocument.load(bytes, { updateMetadata: false });
	} catch (err) {
		// pdf-lib's error classes are compiled to ES5, so `instanceof EncryptedPDFError`
		// is always false: recognise the error by its message instead.
		const message = err instanceof Error ? err.message : '';
		throw new Error(/\bis encrypted\b/.test(message) ? ENCRYPTED_MESSAGE : INVALID_MESSAGE);
	}
	if (doc.getPageCount() === 0) throw new Error('This PDF has no pages.');
	return doc;
}

/** A new, empty PDF with no "pdf-lib" producer, creator or dates stamped on it. */
export function createPdf(): Promise<PDFDocument> {
	return PDFDocument.create({ updateMetadata: false });
}

/** "1 page" / "3 pages". */
export function pages(n: number): string {
	return `${n} page${n === 1 ? '' : 's'}`;
}

export interface PageSelection {
	/** Every selected page, 0-based, in the order written (duplicates kept). */
	pages: number[];
	/** One list per comma-separated item, 0-based. */
	groups: number[][];
}

const RANGE_HINT = 'Use page numbers like 1-3, 5, 8-.';

/**
 * Parse a page list such as "1-3, 5, 8-, odd, last" for a document with
 * `pageCount` pages. Items are separated by commas or spaces:
 *   5        a single page
 *   1-3      a range; 5-1 runs backwards
 *   8-  -3   open ranges: page 8 to the end, page 1 to 3
 *   last     the last page (also inside ranges: last-1 reverses the whole document)
 *   odd even all
 * Returns 0-based page indices. An empty string selects nothing.
 */
export function parsePageRanges(text: string, pageCount: number): PageSelection {
	const items = text
		.toLowerCase()
		.replace(/\s*[-–—]\s*/g, '-')
		.split(/[\s,;]+/)
		.filter(Boolean);
	const groups: number[][] = [];

	const pageNumber = (token: string, item: string): number => {
		if (token === 'last') return pageCount;
		if (!/^\d+$/.test(token)) throw new Error(`Couldn't read "${item}". ${RANGE_HINT}`);
		const n = Number(token);
		if (n < 1) throw new Error('Page numbers start at 1.');
		if (n > pageCount) throw new Error(`Page ${n} doesn't exist — this PDF has ${pages(pageCount)}.`);
		return n;
	};

	for (const item of items) {
		if (item === 'all') {
			groups.push(Array.from({ length: pageCount }, (_, i) => i));
			continue;
		}
		if (item === 'odd' || item === 'even') {
			const start = item === 'odd' ? 0 : 1;
			const group: number[] = [];
			for (let i = start; i < pageCount; i += 2) group.push(i);
			if (!group.length) throw new Error(`There are no ${item} pages — this PDF has ${pages(pageCount)}.`);
			groups.push(group);
			continue;
		}
		const parts = item.split('-');
		if (parts.length === 1) {
			groups.push([pageNumber(parts[0]!, item) - 1]);
			continue;
		}
		if (parts.length !== 2 || (parts[0] === '' && parts[1] === ''))
			throw new Error(`Couldn't read "${item}". ${RANGE_HINT}`);
		const from = parts[0] === '' ? 1 : pageNumber(parts[0]!, item);
		const to = parts[1] === '' ? pageCount : pageNumber(parts[1]!, item);
		const step = from <= to ? 1 : -1;
		const group: number[] = [];
		for (let n = from; n !== to + step; n += step) group.push(n - 1);
		groups.push(group);
	}
	return { pages: groups.flat(), groups };
}

/**
 * Compact a list of 0-based pages into 1-based runs:
 * [0,1,2,4,7,6,5] → ["1-3", "5", "8-6"].
 */
export function pageRuns(list: number[]): string[] {
	const runs: string[] = [];
	let i = 0;
	while (i < list.length) {
		const start = list[i]!;
		let j = i;
		const step = list[i + 1] === start + 1 ? 1 : list[i + 1] === start - 1 ? -1 : 0;
		if (step) while (list[j + 1] === list[j]! + step) j++;
		runs.push(j === i ? `${start + 1}` : `${start + 1}-${list[j]! + 1}`);
		i = j + 1;
	}
	return runs;
}

/** Human-readable page list: [0,1,2,4] → "pages 1–3, 5"; [3] → "page 4". */
export function describePages(list: number[]): string {
	const runs = pageRuns(list).map((r) => r.replace('-', '–'));
	const single = list.length === 1;
	return `${single ? 'page' : 'pages'} ${runs.join(', ')}`;
}
