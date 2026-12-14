/**
 * Batch runs for file tools: the same work on several files, one after another, each file's
 * result or error kept without stopping the rest, and "Download all" as a ZIP. Pure: no DOM.
 * The page side is `BatchList` in ~/lib/batch-list with `<BatchList />`.
 */
import { formatBytes, sizeChange, uniqueNames } from './file-utils';
import { createZip } from './zip';

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

export interface BatchHooks<T> {
	/** Before each input is started. */
	onStart?(index: number): void;
	/** After each input, with its outcome. */
	onDone?(index: number, outcome: Outcome<T>): void;
	/** Checked before each input: true stops the run (e.g. new files were opened). */
	stopped?(): boolean;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Run `work` on each input in turn. A thrown error becomes that input's outcome and the run goes
 * on. Stopped runs return the outcomes so far.
 */
export async function runBatch<I, T>(
	inputs: readonly I[],
	work: (input: I, index: number) => Promise<T>,
	hooks: BatchHooks<T> = {},
): Promise<Outcome<T>[]> {
	const outcomes: Outcome<T>[] = [];
	for (const [index, input] of inputs.entries()) {
		if (hooks.stopped?.()) break;
		hooks.onStart?.(index);
		let outcome: Outcome<T>;
		try {
			outcome = { ok: true, value: await work(input, index) };
		} catch (err) {
			outcome = { ok: false, error: message(err) };
		}
		outcomes.push(outcome);
		hooks.onDone?.(index, outcome);
	}
	return outcomes;
}

export interface NamedBytes {
	name: string;
	data: Uint8Array;
}

/** A ZIP of the files, with repeated names made unique ("a.pdf", "a (2).pdf"). */
export function zipFiles(files: readonly NamedBytes[]): Uint8Array {
	const names = uniqueNames(files.map((file) => file.name));
	return createZip(files.map((file, i) => ({ name: names[i]!, data: file.data })));
}

export interface BatchTotals {
	/** Files in the batch. */
	files: number;
	/** Size of each finished file before and after. */
	sizes: { before: number; after: number }[];
	/** Files that failed. */
	failed: number;
	/** Finished files left out of the download (e.g. couldn't be made smaller). */
	skipped?: number;
}

/** e.g. "3 PDFs · 4.2 MB → 1.1 MB (−74%) · 1 couldn't be processed". */
export function describeBatch(totals: BatchTotals, noun = 'PDF', skippedText = 'unchanged'): string {
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const parts = [plural(totals.files, noun)];
	if (totals.sizes.length) {
		const before = totals.sizes.reduce((sum, s) => sum + s.before, 0);
		const after = totals.sizes.reduce((sum, s) => sum + s.after, 0);
		parts.push(`${formatBytes(before)} → ${formatBytes(after)} (${sizeChange(before, after)})`);
	}
	if (totals.skipped) parts.push(`${totals.skipped} ${skippedText}`);
	if (totals.failed) parts.push(`${totals.failed} couldn't be processed`);
	return parts.join(' · ');
}
