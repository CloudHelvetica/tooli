/**
 * PDF helpers that don't need pdf-lib: error messages and page lists
 * ("1-3, 5, 8-"). Re-exported by ./pdf; import from here in code that should
 * not load pdf-lib (e.g. pages that only render with pdf.js).
 */

export const ENCRYPTED_MESSAGE =
	"This PDF is encrypted (password-protected or restricted), so it can't be edited here.";
export const INVALID_MESSAGE = "This doesn't look like a valid PDF.";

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

export interface PageRangeOptions {
	/**
	 * Leave out pages past the end instead of failing, for one list used on PDFs of different
	 * lengths: "1-3" selects pages 1-2 of a 2-page PDF. It still fails when none are left.
	 */
	skipMissing?: boolean;
}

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
export function parsePageRanges(
	text: string,
	pageCount: number,
	options: PageRangeOptions = {},
): PageSelection {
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
		if (n > pageCount && !options.skipMissing)
			throw new Error(`Page ${n} doesn't exist — this PDF has ${pages(pageCount)}.`);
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
		// "8-" or "8-last" past the end selects nothing, rather than running backwards to the end.
		if (from > pageCount && (parts[1] === '' || parts[1] === 'last')) {
			groups.push([]);
			continue;
		}
		const step = from <= to ? 1 : -1;
		const group: number[] = [];
		for (let n = from; n !== to + step; n += step) group.push(n - 1);
		groups.push(group);
	}
	if (options.skipMissing) {
		const kept = groups.map((group) => group.filter((i) => i < pageCount)).filter((g) => g.length);
		if (items.length && !kept.length)
			throw new Error(`None of these pages exist — this PDF has ${pages(pageCount)}.`);
		return { pages: kept.flat(), groups: kept };
	}
	return { pages: groups.flat(), groups };
}

/** The pages a list selects, once each and in ascending order; an empty list selects every page. */
export function pageSet(text: string, pageCount: number, options?: PageRangeOptions): number[] {
	const { pages: list } = parsePageRanges(text, pageCount, options);
	if (!list.length) return Array.from({ length: pageCount }, (_, i) => i);
	return [...new Set(list)].sort((a, b) => a - b);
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

/** A page list as text for a page field: [0,1,2,4] → "1-3, 5". */
export function formatPageList(list: number[]): string {
	return pageRuns(list).join(', ');
}

/**
 * Click-to-select for page lists. Clicking a listed page removes every copy of
 * it; clicking another page appends it. With `from` (the page clicked before,
 * for Shift-click) the whole run from `from` to `page` is added or removed.
 * Order is kept, so a list typed as "5, 1-3" stays in that order.
 */
export function togglePage(list: number[], page: number, from?: number): number[] {
	const adding = !list.includes(page);
	const run: number[] = [];
	const start = from ?? page;
	const step = start <= page ? 1 : -1;
	for (let n = start; n !== page + step; n += step) run.push(n);
	if (!adding) {
		const drop = new Set(run);
		return list.filter((n) => !drop.has(n));
	}
	const present = new Set(list);
	return [...list, ...run.filter((n) => !present.has(n))];
}

/** Human-readable page list: [0,1,2,4] → "pages 1–3, 5"; [3] → "page 4". */
export function describePages(list: number[]): string {
	const runs = pageRuns(list).map((r) => r.replace('-', '–'));
	const single = list.length === 1;
	return `${single ? 'page' : 'pages'} ${runs.join(', ')}`;
}
