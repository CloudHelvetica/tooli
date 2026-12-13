export type Direction = 'csv-json' | 'json-csv';

export interface CsvOptions {
	/** Field separator, a single character. Default: comma. */
	delimiter?: string;
	/** CSV → JSON: the first row holds the column names. JSON → CSV: write a header row. Default: true. */
	header?: boolean;
	/** JSON indent (CSV → JSON only). Default: 2. */
	indent?: number;
}

export const DELIMITERS = { comma: ',', semicolon: ';', tab: '\t' } as const;
export type DelimiterName = keyof typeof DELIMITERS;

export const SAMPLES: Record<Direction, string> = {
	'csv-json': `id,name,city,quote
1,Ada Lovelace,London,"She said ""hello, world"""
2,Grace Hopper,New York,"Multi-line
values work too"
3,Linus Torvalds,Helsinki,
`,
	'json-csv': `[
  { "id": 1, "name": "Ada Lovelace", "city": "London", "quote": "She said \\"hello, world\\"" },
  { "id": 2, "name": "Grace Hopper", "city": "New York", "quote": "Multi-line\\nvalues work too" },
  { "id": 3, "name": "Linus Torvalds", "city": "Helsinki", "quote": null }
]`,
};

function checkDelimiter(delimiter: string): void {
	if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\n' || delimiter === '\r') {
		throw new Error('The delimiter must be a single character other than a quote or line break.');
	}
}

/**
 * Parse CSV per RFC 4180: quoted fields, `""` as an escaped quote, delimiters
 * and line breaks inside quotes, and CRLF / LF / CR row endings. Blank lines
 * are skipped; every value is returned as a string.
 */
export function parseCsv(text: string, delimiter = ','): string[][] {
	checkDelimiter(delimiter);
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false; // the current field started with a quote
	let line = 1;
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // skip a byte-order mark

	const endRow = () => {
		row.push(field);
		// A line with nothing on it is not a record (but `""` on its own is).
		if (row.length > 1 || field !== '' || quoted) rows.push(row);
		row = [];
		field = '';
		quoted = false;
	};

	while (i < text.length) {
		const c = text.charAt(i);
		if (c === '"' && field === '' && !quoted) {
			quoted = true;
			const startLine = line;
			i++;
			for (;;) {
				if (i >= text.length) throw new Error(`Unterminated quoted field starting on line ${startLine}.`);
				const q = text.charAt(i);
				if (q === '"') {
					if (text.charAt(i + 1) !== '"') break;
					field += '"';
					i += 2;
					continue;
				}
				if (q === '\n' || (q === '\r' && text.charAt(i + 1) !== '\n')) line++;
				field += q;
				i++;
			}
			i++; // closing quote
		} else if (c === delimiter) {
			row.push(field);
			field = '';
			quoted = false;
			i++;
		} else if (c === '\n' || c === '\r') {
			endRow();
			line++;
			i += c === '\r' && text.charAt(i + 1) === '\n' ? 2 : 1;
		} else {
			// Includes stray text after a closing quote, which is kept as-is.
			field += c;
			i++;
		}
	}
	if (row.length > 0 || field !== '' || quoted) endRow();
	return rows;
}

/** Quote a field only when RFC 4180 requires it (or it has edge whitespace). */
function escapeField(value: string, delimiter: string): string {
	const needsQuotes = value.includes(delimiter) || /["\r\n]|^\s|\s$/.test(value);
	return needsQuotes ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Serialise rows of cells to CSV. */
export function serializeCsv(rows: readonly (readonly string[])[], delimiter = ',', eol = '\n'): string {
	checkDelimiter(delimiter);
	return rows.map((row) => row.map((cell) => escapeField(cell, delimiter)).join(delimiter)).join(eol);
}

/** Column names from a header row: blanks are named, duplicates numbered. */
function headerNames(cells: readonly string[]): string[] {
	const seen = new Set<string>();
	return cells.map((cell, index) => {
		const base = cell.trim() || `column_${index + 1}`;
		let name = base;
		for (let n = 2; seen.has(name); n++) name = `${base}_${n}`;
		seen.add(name);
		return name;
	});
}

/**
 * Convert CSV to JSON: an array of objects keyed by the header row, or an
 * array of arrays when `header` is off. Values stay strings.
 */
export function csvToJson(csv: string, options: CsvOptions = {}): string {
	const { delimiter = ',', header = true, indent = 2 } = options;
	if (csv.trim() === '') return '';
	const rows = parseCsv(csv, delimiter);
	if (rows.length === 0) return '';
	if (!header) return JSON.stringify(rows, null, indent);
	const [first = [], ...body] = rows;
	const width = Math.max(first.length, ...body.map((r) => r.length));
	const names = headerNames(Array.from({ length: width }, (_, index) => first[index] ?? ''));
	const records = body.map((cells) => {
		const record: Record<string, string> = {};
		names.forEach((name, index) => {
			Object.defineProperty(record, name, {
				value: cells[index] ?? '',
				enumerable: true,
				writable: true,
				configurable: true,
			});
		});
		return record;
	});
	return JSON.stringify(records, null, indent);
}

function cellText(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'object') return JSON.stringify(value);
	return String(value);
}

/**
 * Convert JSON to CSV. Accepts an array of flat objects (columns are the union
 * of all keys, in first-seen order) or an array of arrays. Nested values are
 * written as JSON text.
 */
export function jsonToCsv(json: string, options: CsvOptions = {}): string {
	const { delimiter = ',', header = true } = options;
	checkDelimiter(delimiter);
	if (json.trim() === '') return '';
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch (err) {
		throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (data !== null && typeof data === 'object' && !Array.isArray(data)) data = [data];
	if (!Array.isArray(data)) throw new Error('Expected a JSON array of objects (one object per row).');
	const items: unknown[] = data;
	if (items.length === 0) return '';

	if (items.every((item) => Array.isArray(item))) {
		return serializeCsv(
			(items as unknown[][]).map((cells) => cells.map(cellText)),
			delimiter,
		);
	}

	const columns: string[] = [];
	const seen = new Set<string>();
	items.forEach((item, index) => {
		if (item === null || typeof item !== 'object' || Array.isArray(item)) {
			throw new Error(
				`Item ${index + 1} is not an object — expected an array of objects (one object per row).`,
			);
		}
		for (const key of Object.keys(item)) {
			if (!seen.has(key)) {
				seen.add(key);
				columns.push(key);
			}
		}
	});
	const rows = (items as Record<string, unknown>[]).map((item) =>
		columns.map((column) => (Object.hasOwn(item, column) ? cellText(item[column]) : '')),
	);
	return serializeCsv(header ? [columns, ...rows] : rows, delimiter);
}

export function convert(input: string, direction: Direction, options: CsvOptions = {}): string {
	return direction === 'csv-json' ? csvToJson(input, options) : jsonToCsv(input, options);
}
