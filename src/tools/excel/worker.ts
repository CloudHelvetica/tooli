/**
 * Runs the workbook reading and writing off the main thread, so large sheets don't freeze the
 * page. The page talks to it with `call()` from ./client.
 */
import { blobSource } from '~/lib/unzip';
import { createZip } from '~/lib/zip';
import {
	buildXlsx,
	cellText,
	columnName,
	formatRange,
	openWorkbook,
	parseInput,
	sheetNames,
	sheetTable,
	sniffFormat,
	tableToCsv,
	tableToJson,
	widest,
	type Cell,
	type Sheet,
	type Table,
	type ValueMode,
	type Workbook,
	type WriteSheet,
	type WriteValue,
} from './logic';
import { serialToIso } from './number-format';

/** How many rows and columns the page previews. */
const PREVIEW_ROWS = 100;
const PREVIEW_COLUMNS = 60;

export type CellKind = 'text' | 'number' | 'date' | 'boolean' | 'error' | 'empty';
export interface PreviewCell {
	text: string;
	kind: CellKind;
}
export interface Preview {
	/** Column headings (letters for a sheet, numbers for input). */
	columns: string[];
	/** Row headings. */
	rowLabels: string[];
	cells: PreviewCell[][];
	rowCount: number;
	columnCount: number;
}

export interface ReadOptions {
	values: ValueMode;
	fillMerged: boolean;
	format: 'csv' | 'json';
	delimiter: string;
	shape: 'objects' | 'arrays';
}

export interface WriteOptions {
	format: 'auto' | 'csv' | 'json';
	delimiter: string;
	detectTypes: boolean;
	header: boolean;
}

export interface InputSheet {
	name: string;
	text: string;
}

export type Request =
	| { type: 'open'; file: Blob }
	| { type: 'sheet'; index: number; options: ReadOptions }
	| { type: 'all'; options: ReadOptions }
	| { type: 'parse'; sheets: InputSheet[]; options: WriteOptions }
	| { type: 'build'; sheets: InputSheet[]; options: WriteOptions };

export interface OpenResult {
	sheets: { name: string; state: string; kind: string }[];
	date1904: boolean;
}
export interface SheetResult {
	output: string;
	range: string;
	preview: Preview;
	merges: number;
}
export interface ParseResult {
	sheets: {
		name: string;
		format: 'csv' | 'json';
		delimiter: string;
		header: boolean;
		rows: number;
		columns: number;
		preview: Preview;
	}[];
}
export interface BuildResult {
	bytes: Uint8Array;
	warnings: string[];
}

let book: Workbook | undefined;
const sheets = new Map<number, Sheet>();

const kindOf = (cell: Cell | undefined): CellKind =>
	!cell
		? 'empty'
		: cell.t === 's'
			? 'text'
			: cell.t === 'n'
				? 'number'
				: cell.t === 'd'
					? 'date'
					: cell.t === 'b'
						? 'boolean'
						: 'error';

function sheetPreview(table: Table, values: ValueMode): Preview {
	const range = table.range;
	const columnCount = table.rows[0]?.length ?? 0;
	const shown = Math.min(columnCount, PREVIEW_COLUMNS);
	return {
		columns: Array.from({ length: shown }, (_, c) => columnName((range?.c1 ?? 0) + c)),
		rowLabels: table.rows.slice(0, PREVIEW_ROWS).map((_, r) => String((range?.r1 ?? 0) + r + 1)),
		cells: table.rows.slice(0, PREVIEW_ROWS).map((row) =>
			Array.from({ length: shown }, (_, c) => {
				const cell = row[c];
				return { text: cellText(cell, values, table.date1904), kind: kindOf(cell) };
			}),
		),
		rowCount: table.rows.length,
		columnCount,
	};
}

function writePreview(rows: WriteValue[][]): Preview {
	const columnCount = widest(rows);
	const shown = Math.min(columnCount, PREVIEW_COLUMNS);
	const cell = (value: WriteValue | undefined): PreviewCell => {
		if (value === null || value === undefined) return { text: '', kind: 'empty' };
		if (typeof value === 'number') return { text: String(value), kind: 'number' };
		if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', kind: 'boolean' };
		if (typeof value === 'string') return { text: value, kind: 'text' };
		return { text: serialToIso(value.serial, value.kind, false, ' ') ?? '', kind: 'date' };
	};
	return {
		columns: Array.from({ length: shown }, (_, c) => columnName(c)),
		rowLabels: rows.slice(0, PREVIEW_ROWS).map((_, r) => String(r + 1)),
		cells: rows.slice(0, PREVIEW_ROWS).map((row) => Array.from({ length: shown }, (_, c) => cell(row[c]))),
		rowCount: rows.length,
		columnCount,
	};
}

async function sheet(index: number): Promise<Sheet> {
	if (!book) throw new Error('Open a workbook first.');
	let parsed = sheets.get(index);
	if (!parsed) {
		parsed = await book.readSheet(index);
		sheets.set(index, parsed);
	}
	return parsed;
}

function exportTable(table: Table, options: ReadOptions): string {
	return options.format === 'csv'
		? // RFC 4180 row endings, which spreadsheets expect; line breaks inside cells stay as they are.
			tableToCsv(table, { values: options.values, delimiter: options.delimiter, eol: '\r\n' })
		: tableToJson(table, { values: options.values, shape: options.shape });
}

function sniff(text: string, options: WriteOptions) {
	const guess = sniffFormat(text);
	return {
		format: options.format === 'auto' ? guess.format : options.format,
		delimiter: options.delimiter === 'auto' ? guess.delimiter : options.delimiter,
	};
}

function toWriteSheets(input: InputSheet[], options: WriteOptions) {
	return input.map((item) => {
		const { format, delimiter } = sniff(item.text, options);
		try {
			const parsed = parseInput(item.text, {
				format,
				delimiter,
				detectTypes: options.detectTypes,
				header: options.header,
				name: item.name,
			});
			return { item, format, delimiter, sheets: parsed };
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			throw new Error(input.length > 1 ? `${item.name}: ${message}` : message);
		}
	});
}

async function handle(request: Request): Promise<unknown> {
	switch (request.type) {
		case 'open': {
			book = undefined;
			sheets.clear();
			book = await openWorkbook(blobSource(request.file));
			return { sheets: book.sheets, date1904: book.date1904 } satisfies OpenResult;
		}
		case 'sheet': {
			const parsed = await sheet(request.index);
			const table = sheetTable(parsed, request.options);
			return {
				output: exportTable(table, request.options),
				range: table.range ? formatRange(table.range) : '',
				preview: sheetPreview(table, request.options.values),
				merges: parsed.merges.length,
			} satisfies SheetResult;
		}
		case 'all': {
			if (!book) throw new Error('Open a workbook first.');
			const names = sheetNames(book.sheets.map((s) => s.name));
			const ext =
				request.options.format === 'csv' ? (request.options.delimiter === '\t' ? 'tsv' : 'csv') : 'json';
			const encoder = new TextEncoder();
			const files = [];
			for (let n = 0; n < book.sheets.length; n++) {
				if (book.sheets[n]!.kind !== 'worksheet') continue;
				const table = sheetTable(await sheet(n), request.options);
				let text = exportTable(table, request.options);
				if (request.options.format === 'csv' && text) text += '\r\n';
				files.push({ name: `${names[n]}.${ext}`, data: encoder.encode(text) });
			}
			return createZip(files);
		}
		case 'parse': {
			const parsed = toWriteSheets(request.sheets, request.options);
			return {
				sheets: parsed.flatMap(({ format, delimiter, sheets: list }) =>
					list.map((s) => ({
						name: s.name,
						format,
						delimiter,
						header: s.header,
						rows: s.rows.length,
						columns: widest(s.rows),
						preview: writePreview(s.rows),
					})),
				),
			} satisfies ParseResult;
		}
		case 'build': {
			const all: WriteSheet[] = toWriteSheets(request.sheets, request.options).flatMap((p) => p.sheets);
			return (await buildXlsx(all)) satisfies BuildResult;
		}
	}
}

self.addEventListener('message', (event: MessageEvent<{ id: number; request: Request }>) => {
	const { id, request } = event.data;
	handle(request).then(
		(result) => {
			const transfer = result instanceof Uint8Array ? [result.buffer] : [];
			if (result && typeof result === 'object' && 'bytes' in result && result.bytes instanceof Uint8Array)
				transfer.push(result.bytes.buffer);
			self.postMessage({ id, ok: true, result }, { transfer: transfer as Transferable[] });
		},
		(err: unknown) => {
			self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
		},
	);
});
