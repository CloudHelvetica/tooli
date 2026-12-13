export type SortMode = 'none' | 'az' | 'za' | 'natural' | 'length';

export interface LineOptions {
	/** Strip leading and trailing whitespace from every line. */
	trim?: boolean;
	/** Drop lines that are empty (or whitespace-only). */
	removeEmpty?: boolean;
	/** Keep only the first occurrence of each line. */
	dedupe?: boolean;
	/** Treat "Apple" and "apple" as duplicates. Only used with `dedupe`. */
	ignoreCase?: boolean;
	sort?: SortMode;
	reverse?: boolean;
	/** Prepend "1. ", "2. "… after everything else. */
	numbers?: boolean;
	prefix?: string;
	suffix?: string;
}

export interface LineResult {
	output: string;
	/** Number of lines in the input. */
	before: number;
	/** Number of lines in the output. */
	after: number;
}

/** Split text into lines (LF or CRLF). A single trailing newline does not start a new line. */
export function splitLines(text: string): string[] {
	if (text === '') return [];
	return text.replace(/\r?\n$/, '').split(/\r?\n/);
}

const SORTERS: Record<Exclude<SortMode, 'none'>, (a: string, b: string) => number> = {
	az: (a, b) => a.localeCompare(b),
	za: (a, b) => b.localeCompare(a),
	natural: new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare,
	length: (a, b) => a.length - b.length,
};

/**
 * Apply the enabled operations in a fixed order:
 * trim → remove empty → deduplicate → sort → reverse → prefix/suffix → line numbers.
 */
export function processLines(text: string, options: LineOptions = {}): LineResult {
	const input = splitLines(text);
	let lines = input;

	if (options.trim) lines = lines.map((line) => line.trim());
	if (options.removeEmpty) lines = lines.filter((line) => line.trim() !== '');
	if (options.dedupe) {
		const seen = new Set<string>();
		lines = lines.filter((line) => {
			const key = options.ignoreCase ? line.toLowerCase() : line;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	const sort = options.sort ?? 'none';
	if (sort !== 'none') {
		const sorter = SORTERS[sort];
		if (!sorter) throw new Error(`Unknown sort mode "${sort}".`);
		lines = [...lines].sort(sorter);
	}
	if (options.reverse) lines = [...lines].reverse();

	const prefix = options.prefix ?? '';
	const suffix = options.suffix ?? '';
	if (prefix || suffix) lines = lines.map((line) => prefix + line + suffix);
	if (options.numbers) lines = lines.map((line, i) => `${i + 1}. ${line}`);

	return { output: lines.join('\n'), before: input.length, after: lines.length };
}

/** Shuffle the lines of `text` (Fisher–Yates). Pass `random` for deterministic results. */
export function shuffleLines(text: string, random: () => number = Math.random): string {
	const lines = splitLines(text);
	for (let i = lines.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const a = lines[i] as string;
		lines[i] = lines[j] as string;
		lines[j] = a;
	}
	return lines.join('\n');
}
