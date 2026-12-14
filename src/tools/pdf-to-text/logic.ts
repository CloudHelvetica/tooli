/**
 * PDF to Text: turn the text runs pdf.js finds on each page into lines and
 * paragraphs. Pure, no DOM — the page only feeds in pdf.js's text items.
 */

/** The parts of a pdf.js text item this module uses. */
export interface TextItemLike {
	str: string;
	/** [a, b, c, d, e, f]: e, f is the start of the baseline in PDF user space. */
	transform: number[];
	width: number;
	height: number;
	hasEOL: boolean;
}

export interface TextRun {
	str: string;
	/** Start of the baseline on the displayed page, in points from the top left (y down). */
	x: number;
	y: number;
	width: number;
	/** Font size. */
	size: number;
	/** pdf.js saw the end of a line after this run. */
	eol: boolean;
}

export interface Line {
	text: string;
	/** Baseline of the line's first run (points from the top). */
	y: number;
	/** Largest font size on the line. */
	size: number;
}

export type Layout = 'lines' | 'paragraphs';
export type PageBreak = 'blank' | 'marker' | 'formfeed' | 'none';

/** Convert pdf.js items, mapping positions with `toView` (user space → displayed page). */
export function toRuns(items: TextItemLike[], toView: (x: number, y: number) => number[]): TextRun[] {
	return items.map((item) => {
		const [x = 0, y = 0] = toView(item.transform[4] ?? 0, item.transform[5] ?? 0);
		const size = item.height || Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0);
		return { str: item.str, x, y, width: item.width, size, eol: item.hasEOL };
	});
}

/** Group a page's runs, in the order they were drawn, into lines. */
export function pageLines(runs: TextRun[]): Line[] {
	const lines: Line[] = [];
	let line: (Line & { end: number }) | undefined;
	let breakNext = false;

	const finish = () => {
		if (!line) return;
		const text = line.text.replace(/\s+$/, '');
		if (text) lines.push({ text, y: line.y, size: line.size });
		line = undefined;
	};

	for (const run of runs) {
		const blank = !run.str.trim();
		if (blank) {
			// Spaces carry no reliable position; keep one if it separates words.
			if (line && run.str && !breakNext && !/\s$/.test(line.text)) line.text += ' ';
		} else {
			const moved = line && Math.abs(run.y - line.y) > 0.5 * Math.max(run.size, line.size, 1);
			if (!line || breakNext || moved) {
				finish();
				line = { text: run.str.replace(/^\s+/, ''), y: run.y, size: run.size, end: run.x + run.width };
			} else {
				const gap = run.x - line.end;
				const spaced = /\s$/.test(line.text) || /^\s/.test(run.str);
				if (!spaced && gap > 0.2 * Math.max(run.size, 1)) line.text += ' ';
				line.text += run.str;
				line.size = Math.max(line.size, run.size);
				line.end = run.x + run.width;
			}
		}
		breakNext = run.eol;
	}
	finish();
	return lines;
}

/** The lower quartile: ordinary line spacing is the smallest common gap, wider ones end paragraphs. */
const lowerQuartile = (values: number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 4)] ?? 0;
};

/**
 * Split lines into paragraphs: a new paragraph starts after a gap wider than
 * the page's usual line spacing, when the text jumps back up (a new column),
 * or when the font size changes (a heading).
 */
export function paragraphs(lines: Line[]): Line[][] {
	const gaps = lines.slice(1).map((line, i) => line.y - lines[i]!.y);
	const usual = lowerQuartile(gaps.filter((gap) => gap > 0));
	const out: Line[][] = [];
	lines.forEach((line, i) => {
		const prev = lines[i - 1];
		let fresh = !prev;
		if (prev) {
			const gap = line.y - prev.y;
			const size = Math.max(line.size, prev.size, 1);
			fresh =
				gap <= 0 || gap > Math.max(usual * 1.4, size * 1.1) || Math.abs(line.size - prev.size) > 0.15 * size;
		}
		if (fresh) out.push([line]);
		else out[out.length - 1]!.push(line);
	});
	return out;
}

/** Join a paragraph's lines into one, rejoining words hyphenated at the end of a line. */
export function unwrap(lines: string[]): string {
	let text = '';
	for (const raw of lines) {
		const line = raw.trim();
		if (!text) text = line;
		else if (/­$/.test(text)) text = text.slice(0, -1) + line;
		else if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line)) text = text.slice(0, -1) + line;
		else text += ` ${line}`;
	}
	return text.replace(/­/g, '');
}

/** One page's text: its lines as they are, or unwrapped into paragraphs; blank lines between paragraphs. */
export function pageText(runs: TextRun[], layout: Layout): string {
	return paragraphs(pageLines(runs))
		.map((para) =>
			layout === 'paragraphs' ? unwrap(para.map((l) => l.text)) : para.map((l) => l.text).join('\n'),
		)
		.join('\n\n');
}

/** Join pages: `pages[i]` is the text of page `numbers[i]` (1-based). */
export function joinPages(pages: string[], numbers: number[], pageBreak: PageBreak): string {
	switch (pageBreak) {
		case 'marker':
			return pages.map((text, i) => `--- Page ${numbers[i]} ---\n\n${text}`.trimEnd()).join('\n\n');
		case 'formfeed':
			return pages.join('\n\f');
		case 'none':
			return pages.filter(Boolean).join('\n');
		case 'blank':
			return pages.filter(Boolean).join('\n\n');
	}
}

/** Word and character counts, e.g. "1,234 words · 6,789 characters". */
export function describeText(text: string): string {
	const words = text.match(/[\p{L}\p{N}]+(?:['’\-.][\p{L}\p{N}]+)*/gu)?.length ?? 0;
	const chars = [...text.replace(/[\f\n]/g, '')].length;
	const fmt = new Intl.NumberFormat('en');
	return `${fmt.format(words)} word${words === 1 ? '' : 's'} · ${fmt.format(chars)} character${chars === 1 ? '' : 's'}`;
}
