/** Cleaning steps for CSV tables. Pure functions, no DOM. */
import { parseCsv } from '~/tools/csv-json/logic';

export const DELIMITERS = {
	comma: { char: ',', label: 'Comma ,' },
	semicolon: { char: ';', label: 'Semicolon ;' },
	tab: { char: '\t', label: 'Tab' },
	pipe: { char: '|', label: 'Pipe |' },
} as const;
export type DelimiterName = keyof typeof DELIMITERS;

/** The delimiter that cuts the first rows into the most columns, evenly. */
export function detectDelimiter(text: string): DelimiterName {
	// Up to 64 KB, ending with a whole line.
	let sample = text.slice(0, 65_536);
	if (sample.length < text.length) sample = sample.slice(0, sample.lastIndexOf('\n') + 1) || sample;
	let best: DelimiterName = 'comma';
	let most = 0;
	for (const name of Object.keys(DELIMITERS) as DelimiterName[]) {
		let rows: string[][];
		try {
			rows = parseCsv(sample, DELIMITERS[name].char).slice(0, 100);
		} catch {
			continue; // The sample may end inside a quoted field.
		}
		const width = rows[0]?.length ?? 0;
		if (width < 2) continue;
		const even = rows.filter((row) => row.length === width).length / rows.length;
		const score = even * even * Math.log2(width + 1);
		if (score > most) [best, most] = [name, score];
	}
	return best;
}

export interface Split {
	/** Name of the column to split, and what to split it at. */
	column: string;
	separator: string;
	/** Names of the new columns; missing ones are numbered after the old name. */
	names: string[];
}

export interface CleanOptions {
	/** The first row holds the column names. */
	header: boolean;
	/** Remove spaces around values, and runs of spaces within them. */
	trim: boolean;
	/** Turn unusual spaces into plain ones and drop invisible characters. */
	invisible: boolean;
	/** Empty cells that hold a stand-in such as N/A or null. */
	placeholders: boolean;
	emptyRows: boolean;
	emptyColumns: boolean;
	/** Rename columns to lower_case_with_underscores. */
	snakeNames: boolean;
	splits: Split[];
	dedupe: 'off' | 'first' | 'last';
	/** Columns to compare; all of them if empty. */
	dedupeColumns: string[];
	dedupeIgnoreCase: boolean;
}

export interface Changes {
	cells: number;
	placeholders: number;
	emptyRows: number;
	emptyColumns: number;
	duplicates: number;
	split: number;
	/** Rows with fewer or more cells than there are columns. */
	uneven: number;
}

export interface Table {
	header: string[];
	/** The column names before any were split. */
	columns: string[];
	rows: string[][];
	/** For each row, its number among the file's rows (the header is row 1 if there is one). */
	sources: number[];
	changes: Changes;
}

// Not “NA” or “None”: those are also Namibia's country code and an ordinary answer.
const PLACEHOLDERS = new Set(['n/a', '#n/a', 'n.a.', 'null', 'nil', 'nan', 'undefined', '-', '–', '—', '?']);
// Zero-width characters, direction marks, soft hyphens and control characters. Zero-width joiners
// stay: emoji and several scripts need them.
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2060\ufeff\u00ad]|[^\P{Cc}\t\r\n]/gu;
const ODD_SPACE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;

export function snakeCase(name: string): string {
	return (
		name
			.normalize('NFKD')
			.replace(/\p{M}/gu, '')
			.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1_$2')
			.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1_$2')
			.replace(/[^\p{L}\p{N}]+/gu, '_')
			.replace(/^_+|_+$/g, '')
			.toLowerCase() || 'column'
	);
}

/** Give every column a name of its own. */
export function uniqueHeader(names: string[]): string[] {
	const used = new Set<string>();
	return names.map((name, i) => {
		const base = name || `column_${i + 1}`;
		let unique = base;
		for (let n = 2; used.has(unique); n++) unique = `${base}_${n}`;
		used.add(unique);
		return unique;
	});
}

/** Apply the chosen steps, in the order they appear on the page. The input is not changed. */
export function cleanTable(input: string[][], options: CleanOptions): Table {
	const changes: Changes = {
		cells: 0,
		placeholders: 0,
		emptyRows: 0,
		emptyColumns: 0,
		duplicates: 0,
		split: 0,
		uneven: 0,
	};
	const tidy = (value: string): string => {
		let text = value;
		if (options.invisible) text = text.replace(INVISIBLE, '').replace(ODD_SPACE, ' ');
		if (options.trim) text = text.trim().replace(/ {2,}/g, ' ');
		return text;
	};
	const cell = (value: string): string => {
		const text = tidy(value);
		if (options.placeholders && PLACEHOLDERS.has(text.trim().toLowerCase())) {
			changes.placeholders++;
			return '';
		}
		if (text !== value) changes.cells++;
		return text;
	};

	const width = input.reduce((most, row) => Math.max(most, row.length), 0);
	const named = options.header ? (input[0] ?? []) : [];
	let header = Array.from({ length: width }, (_, i) => tidy(named[i] ?? '').trim());
	if (options.snakeNames) header = header.map((name) => name && snakeCase(name));
	header = uniqueHeader(header);

	const expected = options.header ? (input[0]?.length ?? 0) : width;
	let rows: string[][] = [];
	let sources: number[] = [];
	for (let i = options.header ? 1 : 0; i < input.length; i++) {
		const raw = input[i]!;
		const row = raw.map(cell);
		if (options.emptyRows && row.every((value) => value.trim() === '')) {
			changes.emptyRows++;
			continue;
		}
		if (raw.length !== expected) changes.uneven++;
		while (row.length < width) row.push('');
		rows.push(row);
		sources.push(i + 1);
	}

	if (options.emptyColumns && rows.length) {
		const keep = header.map((_, c) => rows.some((row) => row[c]!.trim() !== ''));
		changes.emptyColumns = keep.filter((k) => !k).length;
		if (changes.emptyColumns) {
			header = header.filter((_, c) => keep[c]);
			rows = rows.map((row) => row.filter((_, c) => keep[c]));
		}
	}

	const columns = header;
	for (const split of options.splits) {
		const at = header.indexOf(split.column);
		if (at === -1 || !split.separator) continue;
		const wanted = split.names.length;
		const pieces = rows.map((row) => {
			const parts = row[at]!.split(split.separator);
			// With names given, the last column takes whatever is left over.
			if (wanted > 1 && parts.length > wanted)
				parts.splice(wanted - 1, Infinity, parts.slice(wanted - 1).join(split.separator));
			return options.trim ? parts.map((part) => part.trim()) : parts;
		});
		const count = Math.max(
			wanted,
			pieces.reduce((most, parts) => Math.max(most, parts.length), 1),
		);
		if (count < 2) continue;
		changes.split += pieces.filter((parts) => parts.length > 1).length;
		const names = Array.from({ length: count }, (_, i) => split.names[i] || `${split.column}_${i + 1}`);
		header = uniqueHeader([...header.slice(0, at), ...names, ...header.slice(at + 1)]);
		rows = rows.map((row, r) => [
			...row.slice(0, at),
			...Array.from({ length: count }, (_, i) => pieces[r]![i] ?? ''),
			...row.slice(at + 1),
		]);
	}

	if (options.dedupe !== 'off') {
		const chosen = options.dedupeColumns.map((name) => header.indexOf(name)).filter((c) => c !== -1);
		const compared = chosen.length ? chosen : header.map((_, c) => c);
		const key = (row: string[]) => {
			const text = JSON.stringify(compared.map((c) => row[c]));
			return options.dedupeIgnoreCase ? text.toLowerCase() : text;
		};
		const seen = new Set<string>();
		const keep = new Array<boolean>(rows.length);
		const visit = (r: number) => {
			const k = key(rows[r]!);
			keep[r] = !seen.has(k);
			seen.add(k);
		};
		if (options.dedupe === 'first') for (let r = 0; r < rows.length; r++) visit(r);
		else for (let r = rows.length - 1; r >= 0; r--) visit(r);
		changes.duplicates = keep.filter((k) => !k).length;
		rows = rows.filter((_, r) => keep[r]);
		sources = sources.filter((_, r) => keep[r]);
	}
	return { header, columns, rows, sources, changes };
}
