import { type Change, diffChars, diffLines, diffWords } from 'diff';

export type DiffMode = 'lines' | 'words' | 'chars';

export interface DiffPart {
	type: 'add' | 'remove' | 'same';
	value: string;
}

export interface DiffResult {
	parts: DiffPart[];
	/** Number of added / removed units (lines, words or characters, depending on the mode). */
	added: number;
	removed: number;
	identical: boolean;
}

/** Give up instead of freezing the page on huge, very different inputs. */
const TIMEOUT_MS = 2000;

const normalize = (text: string) => text.replace(/\r\n?/g, '\n');
/** In line mode a missing final newline should not show up as a change. */
const endWithNewline = (text: string) => (text === '' || text.endsWith('\n') ? text : `${text}\n`);

function size(change: Change, mode: DiffMode): number {
	return mode === 'words' ? (change.value.match(/\S+/g)?.length ?? 0) : change.count;
}

export function computeDiff(original: string, changed: string, mode: DiffMode = 'lines'): DiffResult {
	const a = normalize(original);
	const b = normalize(changed);
	const options = { timeout: TIMEOUT_MS };
	let changes: Change[] | undefined;
	if (mode === 'lines') changes = diffLines(endWithNewline(a), endWithNewline(b), options);
	else if (mode === 'words') changes = diffWords(a, b, options);
	else if (mode === 'chars') changes = diffChars(a, b, options);
	else throw new Error(`Unknown diff mode "${String(mode)}".`);
	if (!changes) {
		throw new Error(
			'These texts are too large and too different to compare quickly. Try line mode or smaller inputs.',
		);
	}

	const result: DiffResult = { parts: [], added: 0, removed: 0, identical: true };
	for (const change of changes) {
		const type = change.added ? 'add' : change.removed ? 'remove' : 'same';
		if (type === 'add') result.added += size(change, mode);
		if (type === 'remove') result.removed += size(change, mode);
		if (type !== 'same') result.identical = false;
		result.parts.push({ type, value: change.value });
	}
	return result;
}

/** Explode line-mode parts into one entry per line (without the trailing newline) for a unified view. */
export function toLines(parts: DiffPart[]): DiffPart[] {
	const lines: DiffPart[] = [];
	for (const part of parts) {
		const values = part.value.split('\n');
		if (values.at(-1) === '') values.pop();
		for (const value of values) lines.push({ type: part.type, value });
	}
	return lines;
}
