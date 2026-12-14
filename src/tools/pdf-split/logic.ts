/** Split PDF: plan which pages go into which output file, then build them. Pure, no DOM. */
import { createPdf, describePages, loadPdf, pageRuns, pages, parsePageRanges } from '~/lib/pdf';

export type SplitMode = 'extract' | 'remove' | 'ranges' | 'each' | 'every';

export interface SplitPart {
	/** 0-based page indices, in output order. */
	pages: number[];
	/** Short label for the file name, e.g. "p1-3". */
	label: string;
}

/** File-name label for a list of pages: "p1-3", "p5", "p1-3_7"; falls back to "part-2" when long. */
export function partLabel(list: number[], index: number): string {
	const label = `p${pageRuns(list).join('_')}`;
	return label.length <= 24 ? label : `part-${index + 1}`;
}

const all = (count: number) => Array.from({ length: count }, (_, i) => i);
const part = (list: number[], index = 0): SplitPart => ({ pages: list, label: partLabel(list, index) });

/** Work out the output files for a split. Throws a readable Error for unusable input. */
export function planSplit(mode: SplitMode, rangeText: string, pageCount: number, every = 1): SplitPart[] {
	// "every" ignores the page list, so a stale or invalid list can't block it.
	const selection = mode === 'every' ? { pages: [], groups: [] } : parsePageRanges(rangeText, pageCount);
	switch (mode) {
		case 'extract':
			if (!selection.pages.length) throw new Error('List the pages to keep, e.g. 1-3, 5.');
			return [part(selection.pages)];
		case 'remove': {
			if (!selection.pages.length) throw new Error('List the pages to remove, e.g. 2, 4-5.');
			const removed = new Set(selection.pages);
			const kept = all(pageCount).filter((i) => !removed.has(i));
			if (!kept.length) throw new Error('That would remove every page.');
			return [{ pages: kept, label: 'edited' }];
		}
		case 'ranges':
			if (!selection.groups.length) throw new Error('List one range per file, e.g. 1-3, 4-6, 7-.');
			return selection.groups.map((group, i) => part(group, i));
		case 'each': {
			const list = selection.pages.length ? selection.pages : all(pageCount);
			return list.map((page, i) => part([page], i));
		}
		case 'every': {
			if (!Number.isInteger(every) || every < 1)
				throw new Error('Enter how many pages each file should have.');
			const parts: SplitPart[] = [];
			for (let start = 0; start < pageCount; start += every) {
				parts.push(part(all(pageCount).slice(start, start + every), parts.length));
			}
			return parts;
		}
	}
}

/** One-line summary of a plan, e.g. "3 files: pages 1–3, 4–6, 7–10". */
export function describePlan(parts: SplitPart[]): string {
	if (parts.length === 1)
		return `1 file with ${pages(parts[0]!.pages.length)}: ${describePages(parts[0]!.pages)}`;
	const shown = parts.slice(0, 6).map((p) => describePages(p.pages).replace(/^pages? /, ''));
	const more = parts.length > 6 ? `, … (${parts.length - 6} more)` : '';
	return `${parts.length} files: pages ${shown.join('; ')}${more}`;
}

/** Build one PDF per part. Pages keep their content; document metadata is not copied. */
export async function splitPdf(bytes: Uint8Array, parts: SplitPart[]): Promise<Uint8Array[]> {
	const source = await loadPdf(bytes);
	const outputs: Uint8Array[] = [];
	for (const { pages: list } of parts) {
		const out = await createPdf();
		const copied = await out.copyPages(source, list);
		for (const page of copied) out.addPage(page);
		outputs.push(await out.save());
	}
	return outputs;
}
