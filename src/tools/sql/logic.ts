/**
 * SQL Studio's pure helpers: naming tables after files, turning JSON and other records into
 * columns DuckDB can take as Arrow, and formatting results. No DOM, no WebAssembly.
 */

export type Scalar = string | number | boolean | Date | null;
export type Row = Record<string, unknown>;

/** Kinds of file SQL Studio opens, by extension. */
export type SourceKind = 'csv' | 'json' | 'parquet' | 'excel' | 'sqlite';

export function sourceKind(name: string, head?: Uint8Array): SourceKind | undefined {
	if (head && head.length >= 16 && new TextDecoder().decode(head.subarray(0, 15)) === 'SQLite format 3')
		return 'sqlite';
	if (
		head &&
		head.length >= 4 &&
		head[0] === 0x50 &&
		head[1] === 0x41 &&
		head[2] === 0x52 &&
		head[3] === 0x31
	)
		return 'parquet';
	const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
	if (['csv', 'tsv', 'txt', 'tab', 'psv'].includes(ext)) return 'csv';
	if (['json', 'ndjson', 'jsonl', 'geojson'].includes(ext)) return 'json';
	if (['parquet', 'pq'].includes(ext)) return 'parquet';
	if (['xlsx', 'xlsm'].includes(ext)) return 'excel';
	if (['sqlite', 'sqlite3', 'db', 'db3', 's3db', 'sl3'].includes(ext)) return 'sqlite';
	return undefined;
}

const RESERVED = new Set(
	'all and any as asc between by case cast check collate column constraint create cross default desc distinct do else end except false fetch for foreign from full grant group having in inner intersect into is join lateral left like limit natural not null offset on only or order outer over primary references right select some table then to true union unique using when where window with'.split(
		' ',
	),
);

/** A table name from a file or sheet name: lower-case letters, digits and underscores, unique among `taken`. */
export function tableName(source: string, taken: Iterable<string> = []): string {
	let base = source
		.replace(/\.[a-z0-9]+$/i, '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	if (!base) base = 'data';
	if (/^\d/.test(base) || RESERVED.has(base)) base = `t_${base}`;
	const used = new Set([...taken].map((t) => t.toLowerCase()));
	let name = base;
	for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
	return name;
}

/** Quotes an identifier for SQL: `my table` → `"my table"`. */
export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Quotes a string literal for SQL. */
export const quoteString = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * Records from JSON text: an array of objects, newline-delimited JSON (one object per line), a
 * GeoJSON FeatureCollection (its features' properties), or an object holding such an array.
 */
export function parseJsonRecords(text: string): Row[] {
	const trimmed = text.trim();
	if (!trimmed) throw new Error('This JSON file is empty.');
	let value: unknown;
	try {
		value = JSON.parse(trimmed);
	} catch (error) {
		// Newline-delimited JSON: one value per line.
		const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
		if (lines.length < 2) throw new Error(`This isn’t valid JSON: ${(error as Error).message}`);
		value = lines.map((line, i) => {
			try {
				return JSON.parse(line);
			} catch {
				throw new Error(`Line ${i + 1} isn’t valid JSON.`);
			}
		});
	}
	return toRecords(value);
}

function toRecords(value: unknown): Row[] {
	if (Array.isArray(value)) return value.map((item) => (isPlainObject(item) ? item : { value: item }));
	if (isPlainObject(value)) {
		if (value.type === 'FeatureCollection' && Array.isArray(value.features)) {
			return value.features.map((f: unknown) => {
				const feature = isPlainObject(f) ? f : {};
				const properties = isPlainObject(feature.properties) ? feature.properties : {};
				return { ...properties, geometry: feature.geometry ?? null };
			});
		}
		// The first property that is an array of objects, e.g. { "data": [ … ] }.
		for (const item of Object.values(value)) {
			if (Array.isArray(item) && item.length && item.every(isPlainObject)) return item as Row[];
		}
		return [value];
	}
	return [{ value }];
}

function isPlainObject(value: unknown): value is Row {
	return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** Column names across all rows, in first-seen order. */
export function columnsOf(rows: Row[]): string[] {
	const seen = new Set<string>();
	for (const row of rows) for (const key of Object.keys(row)) seen.add(key);
	return [...seen];
}

function scalar(value: unknown): Scalar {
	if (value === null || value === undefined) return null;
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value === 'bigint')
		return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
			? Number(value)
			: value.toString();
	if (typeof value === 'string' || typeof value === 'boolean') return value;
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
	if (value instanceof Uint8Array)
		return `0x${[...value.slice(0, 64)].map((b) => b.toString(16).padStart(2, '0')).join('')}${value.length > 64 ? '…' : ''}`;
	return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const kindOf = (value: Scalar) => (value === null ? 'null' : value instanceof Date ? 'date' : typeof value);

/**
 * Rows with one type per column, as Arrow needs: numbers, text, true/false or dates. A column
 * mixing kinds becomes text; nested objects and arrays become JSON text.
 */
export function normalizeRows(rows: Row[]): { columns: string[]; rows: Record<string, Scalar>[] } {
	const columns = columnsOf(rows);
	const out = rows.map((row) => {
		const clean: Record<string, Scalar> = {};
		for (const column of columns) clean[column] = scalar(row[column]);
		return clean;
	});
	for (const column of columns) {
		const kinds = new Set(out.map((row) => kindOf(row[column])));
		kinds.delete('null');
		if (kinds.size <= 1) continue;
		for (const row of out) {
			const value = row[column];
			if (value !== null) row[column] = value instanceof Date ? value.toISOString() : String(value);
		}
	}
	return { columns, rows: out };
}

/** A grid with a header row (as from a spreadsheet) as records; blank or repeated headers get names. */
export function gridToRows(grid: unknown[][]): Row[] {
	if (!grid.length) return [];
	const used = new Set<string>();
	const headers = grid[0].map((cell, i) => {
		let name =
			cell === null || cell === undefined || String(cell).trim() === ''
				? `column${i + 1}`
				: String(cell).trim();
		const base = name;
		for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
		used.add(name);
		return name;
	});
	return grid.slice(1).map((cells) => {
		const row: Row = {};
		headers.forEach((header, i) => (row[header] = cells[i] ?? null));
		return row;
	});
}

/** How a result column's values need converting from what Arrow hands back. */
export type ColumnKind = 'timestamp' | 'date' | 'decimal' | 'plain';

/**
 * Places the decimal point in an Arrow decimal's unscaled integer: "-1250" at scale 2 is "-12.50".
 */
export function scaleDecimal(unscaled: string, scale: number): string {
	const negative = unscaled.startsWith('-');
	let digits = unscaled.replace(/^[-+]/, '').replace(/^0+(?=\d)/, '');
	if (scale <= 0) return (negative && digits !== '0' ? '-' : '') + digits;
	digits = digits.padStart(scale + 1, '0');
	const text = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
	return negative && /[1-9]/.test(text) ? `-${text}` : text;
}

/** A result value as JavaScript: timestamps and dates (milliseconds) as Dates, decimals as exact text. */
export function convertValue(value: unknown, kind: ColumnKind, scale = 0): unknown {
	if (value === null || value === undefined || kind === 'plain') return value;
	if (kind === 'timestamp' || kind === 'date') {
		const ms = typeof value === 'bigint' ? Number(value) : value;
		return typeof ms === 'number' ? new Date(ms) : value;
	}
	const raw = (value as { toJSON?: () => unknown }).toJSON?.() ?? value;
	return scaleDecimal(String(raw).replace(/^"|"$/g, ''), scale);
}

/** A result value as text for the results table. */
export function displayValue(value: unknown): string {
	if (value === null || value === undefined) return 'NULL';
	if (value instanceof Date) {
		const iso = value.toISOString();
		return iso.endsWith('T00:00:00.000Z')
			? iso.slice(0, 10)
			: iso.replace('T', ' ').replace(/\.000Z$|Z$/, '');
	}
	if (typeof value === 'object' && !(value instanceof Uint8Array)) {
		const json = (value as { toJSON?: () => unknown }).toJSON?.() ?? value;
		if (typeof json !== 'object' || json === null) return String(json);
		return JSON.stringify(json, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
	}
	return String(value);
}

/** A result value for JSON export: big integers that don't fit a JS number stay exact as text. */
export function jsonValue(value: unknown): unknown {
	if (typeof value === 'bigint') {
		return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
			? Number(value)
			: value.toString();
	}
	if (value instanceof Uint8Array) return displayValue(scalar(value));
	if (value && typeof value === 'object' && !(value instanceof Date)) {
		const json = (value as { toJSON?: () => unknown }).toJSON?.() ?? value;
		if (Array.isArray(json)) return json.map(jsonValue);
		if (json && typeof json === 'object')
			return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, jsonValue(v)]));
		return json;
	}
	return value;
}

/** A starter query for a table. */
export const starterQuery = (table: string) => `SELECT *\nFROM ${quoteIdent(table)}\nLIMIT 100;`;

/** The last statement of a script, without its trailing semicolon, so it can be wrapped in COPY (…). */
export function lastStatement(sql: string): string {
	const statements: string[] = [];
	let current = '';
	let quote: string | null = null;
	for (let i = 0; i < sql.length; i++) {
		const ch = sql[i];
		if (quote) {
			current += ch;
			if (ch === quote) quote = null;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
		} else if (ch === '-' && sql[i + 1] === '-') {
			while (i < sql.length && sql[i] !== '\n') i++;
			current += '\n';
		} else if (ch === '/' && sql[i + 1] === '*') {
			const end = sql.indexOf('*/', i + 2);
			i = end < 0 ? sql.length : end + 1;
			current += ' ';
		} else if (ch === ';') {
			if (current.trim()) statements.push(current.trim());
			current = '';
		} else current += ch;
	}
	if (current.trim()) statements.push(current.trim());
	return statements[statements.length - 1] ?? '';
}
