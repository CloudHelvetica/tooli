/** The open file with every step applied. Lives in the worker, so big files don't freeze the page. */
import { parseCsv, serializeCsv } from '~/tools/csv-json/logic';
import { decodeText, detectEncoding, fixMojibake, type Encoding } from './encoding';
import {
	cleanTable,
	DELIMITERS,
	detectDelimiter,
	type Changes,
	type CleanOptions,
	type DelimiterName,
	type Table,
} from './logic';
import { inferSchema, validate, type Issue, type Schema, type Validation } from './schema';

export interface Settings {
	encoding: Encoding | 'auto';
	delimiter: DelimiterName | 'auto';
	/** Repair UTF-8 that was once read as Windows-1252. */
	repair: boolean;
	clean: CleanOptions;
	schema?: Schema;
}

/** Issues of the same kind in the same column. */
export interface Problem {
	id: number;
	name: string;
	message: string;
	count: number;
	/** False for problems with the columns themselves. */
	inRows: boolean;
}

export interface Result {
	encoding: Encoding;
	delimiter: DelimiterName;
	repaired: boolean;
	/** Characters that could not be read in this encoding. */
	unreadable: number;
	header: string[];
	columns: string[];
	changes: Changes;
	/** Rows in the file, without the header. */
	before: number;
	after: number;
	/** Set when there is a schema that could be used. */
	check?: { total: number; badRows: number; problems: Problem[] };
	schemaError?: string;
}

export interface PreviewRow {
	/** Row number in the file. */
	source: number;
	cells: string[];
	/** What is wrong with each cell, by column. */
	issues: Record<number, string>;
}
/** Which rows to list: all, those with any problem, or those with one kind of problem. */
export type RowFilter = 'all' | 'bad' | number;

const kind = (issue: Issue) => issue.message.replace(/, but row .*/, '');

export class CsvSession {
	private decoded: { key: string; text: string; repaired: boolean } | undefined;
	private parsed: { text: string; delimiter: string; rows: string[][] } | undefined;
	private table: Table | undefined;
	private validation: Validation | undefined;
	private byRow = new Map<number, Issue[]>();
	private readonly detected: Encoding;

	constructor(private readonly bytes: Uint8Array) {
		this.detected = detectEncoding(bytes);
	}

	run(settings: Settings): Result {
		this.table = this.validation = undefined;
		this.byRow = new Map();
		const encoding = settings.encoding === 'auto' ? this.detected : settings.encoding;
		const key = `${encoding} ${settings.repair}`;
		if (this.decoded?.key !== key) {
			const raw = decodeText(this.bytes, encoding);
			const text = settings.repair ? fixMojibake(raw) : raw;
			this.decoded = { key, text, repaired: text !== raw };
		}
		const { text, repaired } = this.decoded;
		const delimiter = settings.delimiter === 'auto' ? detectDelimiter(text) : settings.delimiter;
		if (this.parsed?.text !== text || this.parsed.delimiter !== delimiter)
			this.parsed = { text, delimiter, rows: parseCsv(text, DELIMITERS[delimiter].char) };
		const { rows } = this.parsed;

		const table = cleanTable(rows, settings.clean);
		this.table = table;
		const result: Result = {
			encoding,
			delimiter,
			repaired,
			unreadable: text.split('\ufffd').length - 1,
			header: table.header,
			columns: table.columns,
			changes: table.changes,
			before: Math.max(0, rows.length - (settings.clean.header ? 1 : 0)),
			after: table.rows.length,
		};
		if (!settings.schema) return result;
		try {
			this.validation = validate(table.header, table.rows, settings.schema, {
				rowNumber: (row) => table.sources[row]!,
			});
		} catch (err) {
			result.schemaError = (err as Error).message;
			return result;
		}
		const { issues, total, badRows } = this.validation;
		const problems = new Map<string, Problem>();
		for (const issue of issues) {
			const message = kind(issue);
			const id = `${issue.row < 0} ${issue.name} ${message}`;
			const problem = problems.get(id);
			if (problem) problem.count++;
			else
				problems.set(id, { id: problems.size, name: issue.name, message, count: 1, inRows: issue.row >= 0 });
			if (issue.row < 0) continue;
			const list = this.byRow.get(issue.row);
			if (list) list.push(issue);
			else this.byRow.set(issue.row, [issue]);
		}
		this.problems = [...problems.values()];
		result.check = {
			total,
			badRows,
			problems: this.problems.toSorted((a, b) => Number(a.inRows) - Number(b.inRows) || b.count - a.count),
		};
		return result;
	}
	private problems: Problem[] = [];

	/** One page of rows, and how many the filter leaves in all. */
	rows(filter: RowFilter, from: number, count: number): { total: number; rows: PreviewRow[] } {
		const { table } = this;
		if (!table) return { total: 0, rows: [] };
		let picked: number[] | undefined;
		if (filter !== 'all') {
			const problem = typeof filter === 'number' ? this.problems[filter] : undefined;
			picked = [];
			for (const [row, issues] of this.byRow)
				if (!problem || issues.some((i) => i.name === problem.name && kind(i) === problem.message))
					picked.push(row);
		}
		const total = picked ? picked.length : table.rows.length;
		const rows: PreviewRow[] = [];
		for (let i = from; i < Math.min(total, from + count); i++) {
			const row = picked ? picked[i]! : i;
			const issues: Record<number, string> = {};
			for (const { column, message } of this.byRow.get(row) ?? [])
				issues[column] = issues[column] ? `${issues[column]}. ${message}` : message;
			rows.push({ source: table.sources[row]!, cells: table.rows[row]!, issues });
		}
		return { total, rows };
	}

	infer(): Schema {
		if (!this.table) throw new Error('Open a CSV file first.');
		return inferSchema(this.table.header, this.table.rows);
	}

	/** The cleaned table as UTF-8. The mark makes Excel read it as UTF-8 too. */
	export(delimiter: DelimiterName, options: { header: boolean; mark: boolean }): Blob {
		if (!this.table) throw new Error('Open a CSV file first.');
		const { header, rows } = this.table;
		return write(options.header ? [header, ...rows] : rows, DELIMITERS[delimiter].char, options.mark);
	}

	exportIssues(): Blob {
		const issues = this.validation?.issues ?? [];
		const rows = issues.map(({ row, name, value, message }) => [
			row < 0 ? '' : String(this.table!.sources[row]),
			name,
			value,
			message,
		]);
		return write([['row', 'column', 'value', 'problem'], ...rows], ',', true);
	}
}

/** In pieces, because one string can't hold a very large file. */
function write(rows: string[][], delimiter: string, mark: boolean): Blob {
	const parts = mark ? ['\ufeff'] : [];
	for (let i = 0; i < rows.length; i += 20_000)
		parts.push(`${serializeCsv(rows.slice(i, i + 20_000), delimiter, '\r\n')}\r\n`);
	return new Blob(parts, { type: 'text/csv' });
}
