/**
 * Excel workbooks (.xlsx, .xlsm) ⇄ CSV and JSON, without a spreadsheet library: the workbook is
 * read with the shared ZIP reader and fast-xml-parser, and written as SpreadsheetML by hand.
 * Pure: runs in Node (tests) and in the page's worker.
 */
import { XMLParser } from 'fast-xml-parser';
import { bytesSource, extract, readZip, type ByteSource, type ZipItem } from '~/lib/unzip';
import { createZip, deflate } from '~/lib/zip';
import { parseCsv, serializeCsv } from '../csv-json/logic';
import {
	BUILTIN_FORMATS,
	dateKind,
	formatGeneral,
	formatNumber,
	formatText,
	isDateFormat,
	partsToSerial,
	serialToIso,
} from './number-format';

// ---------------------------------------------------------------------------------------------
// Cells and addresses

/** A cell's value as stored. Dates are numbers with a date format; `z` is the number format. */
export type Cell =
	| { t: 's'; v: string; z?: string }
	| { t: 'n'; v: number; z: string }
	| { t: 'd'; v: number; z: string }
	| { t: 'b'; v: boolean }
	| { t: 'e'; v: string };

export interface Range {
	r1: number;
	c1: number;
	r2: number;
	c2: number;
}

export interface Sheet {
	name: string;
	/** Rows of cells, 0-based; missing rows and cells are empty. */
	rows: (Cell | undefined)[][];
	merges: Range[];
	date1904: boolean;
}

export interface SheetInfo {
	name: string;
	state: 'visible' | 'hidden' | 'veryHidden';
	/** Worksheets hold cells; chart sheets and dialog sheets don't. */
	kind: 'worksheet' | 'chartsheet' | 'other';
}

/** Column letters for a 0-based index: 0 → A, 26 → AA. */
export function columnName(index: number): string {
	let name = '';
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
		name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
	return name;
}

/** 0-based row and column of an A1 reference, or undefined. */
export function parseRef(ref: string): { row: number; col: number } | undefined {
	const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim());
	if (!match) return undefined;
	let col = 0;
	for (const ch of match[1]!.toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
	return { row: Number(match[2]) - 1, col: col - 1 };
}

export function parseRange(ref: string): Range | undefined {
	const [a = '', b = a] = ref.split(':');
	const start = parseRef(a);
	const end = parseRef(b);
	if (!start || !end) return undefined;
	return {
		r1: Math.min(start.row, end.row),
		c1: Math.min(start.col, end.col),
		r2: Math.max(start.row, end.row),
		c2: Math.max(start.col, end.col),
	};
}

export const formatRange = (r: Range) =>
	r.r1 === r.r2 && r.c1 === r.c2
		? `${columnName(r.c1)}${r.r1 + 1}`
		: `${columnName(r.c1)}${r.r1 + 1}:${columnName(r.c2)}${r.r2 + 1}`;

// ---------------------------------------------------------------------------------------------
// XML helpers

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode XML entities and character references (the parser is told to leave them alone). */
export function decodeXml(text: string): string {
	if (!text.includes('&')) return text;
	return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
		if (entity.charAt(0) !== '#') return ENTITIES[entity] ?? match;
		const code = /^#[xX]/.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
	});
}

/** Undo SpreadsheetML's `_xHHHH_` escapes (used for control characters such as `_x000D_`). */
export function unescapeOoxml(text: string): string {
	if (!text.includes('_x')) return text;
	return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** Elements that can repeat, so they are always arrays even when there is just one. */
const REPEATED = new Set([
	'Relationship',
	'sheet',
	'si',
	'r',
	'row',
	'c',
	'numFmt',
	'xf',
	'mergeCell',
	'definedName',
]);

const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@',
	// Keep text exactly: "007" stays a string, and leading and trailing spaces survive.
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: false,
	// Entities are decoded once, by decodeXml, so "&amp;#10;" can't turn into a line break.
	processEntities: false,
	// Some writers prefix every element (x:row); match on local names.
	removeNSPrefix: true,
	ignoreDeclaration: true,
	ignorePiTags: true,
	isArray: (name, _path, _leaf, isAttribute) => !isAttribute && REPEATED.has(name),
});

type Node = Record<string, unknown>;

function parseXml(xml: string, part: string): Node {
	try {
		return parser.parse(xml) as Node;
	} catch (err) {
		throw new Error(
			`The workbook is damaged: ${part} isn't valid XML (${err instanceof Error ? err.message : err}).`,
		);
	}
}

const asNode = (value: unknown): Node | undefined =>
	value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Node) : undefined;
const asList = (value: unknown): Node[] =>
	(Array.isArray(value) ? value : value === undefined ? [] : [value]).filter(
		(v): v is Node => v !== null && typeof v === 'object',
	);
const attr = (node: Node | undefined, name: string): string | undefined => {
	const value = node?.[`@${name}`];
	return typeof value === 'string' ? decodeXml(value) : undefined;
};

/** Raw text content of an element. */
function textOf(node: unknown): string {
	if (typeof node === 'string') return node;
	if (typeof node === 'number' || typeof node === 'boolean') return String(node);
	const text = asNode(node)?.['#text'];
	return typeof text === 'string' ? text : text === undefined ? '' : String(text);
}

/** The text of a string item (`<si>` or `<is>`): plain `<t>` or rich-text runs; phonetic hints skipped. */
function stringItem(node: unknown): string {
	const item = asNode(node);
	if (!item) return unescapeOoxml(decodeXml(textOf(node)));
	let text = item.t === undefined ? '' : textOf(item.t);
	for (const run of asList(item.r)) text += textOf(run.t);
	return unescapeOoxml(decodeXml(text));
}

// ---------------------------------------------------------------------------------------------
// Reading

/** Paths in a package are case-insensitive; relationship targets are relative to their part. */
function resolveTarget(base: string, target: string): string {
	if (target.startsWith('/')) return target.slice(1);
	const parts = base.split('/').slice(0, -1);
	for (const segment of target.split('/')) {
		if (segment === '..') parts.pop();
		else if (segment !== '.' && segment !== '') parts.push(segment);
	}
	return parts.join('/');
}

function relsPath(part: string): string {
	const slash = part.lastIndexOf('/');
	return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

interface Relationship {
	id: string;
	type: string;
	target: string;
}

export interface Workbook {
	sheets: SheetInfo[];
	date1904: boolean;
	/** Parse one sheet's cells (by position in `sheets`). */
	readSheet(index: number): Promise<Sheet>;
}

/** Largest XML part read (sheets of a few hundred thousand rows fit). */
const MAX_PART = 400 * 1024 ** 2;

const XLS_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Open a workbook: reads its sheet list, shared strings and styles; sheets are parsed on demand. */
export async function openWorkbook(input: ByteSource | Uint8Array): Promise<Workbook> {
	const source = input instanceof Uint8Array ? bytesSource(input) : input;
	const head = await source.read(0, 8);
	if (XLS_SIGNATURE.every((b, i) => head[i] === b)) {
		throw new Error(
			'This is an Excel 97–2003 (.xls) file or a password-protected workbook. Open it in Excel or LibreOffice and save it as .xlsx without a password first.',
		);
	}
	let items: ZipItem[];
	try {
		items = (await readZip(source)).items;
	} catch {
		throw new Error("This isn't an Excel workbook (.xlsx). Choose an .xlsx or .xlsm file.");
	}
	const byName = new Map(items.map((item) => [item.name.toLowerCase(), item]));
	const decoder = new TextDecoder();
	const readPart = async (path: string): Promise<string | undefined> => {
		const item = byName.get(path.toLowerCase());
		if (!item) return undefined;
		if (item.size > MAX_PART) {
			throw new Error(
				`Part of this workbook (${item.name}) is over ${MAX_PART / 1024 ** 2} MB uncompressed, too large to read in a browser tab.`,
			);
		}
		const bytes = await extract(source, item);
		// UTF-16 parts are allowed by the spec, though rare.
		if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
		if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
		return decoder.decode(bytes);
	};
	const readRels = async (part: string): Promise<Relationship[]> => {
		const xml = await readPart(relsPath(part));
		if (!xml) return [];
		const root = asNode(parseXml(xml, relsPath(part)).Relationships);
		return asList(root?.Relationship).map((rel) => ({
			id: attr(rel, 'Id') ?? '',
			type: attr(rel, 'Type') ?? '',
			target: resolveTarget(part, attr(rel, 'Target') ?? ''),
		}));
	};

	const rootRels = await readRels('');
	const bookPath =
		rootRels.find((rel) => /\/officeDocument$/.test(rel.type))?.target ??
		(byName.has('xl/workbook.xml') ? 'xl/workbook.xml' : undefined);
	if (byName.has('xl/workbook.bin') || bookPath?.endsWith('.bin')) {
		throw new Error(
			"This is an Excel binary workbook (.xlsb), which isn't supported. Save it as .xlsx in Excel first.",
		);
	}
	const bookXml = bookPath ? await readPart(bookPath) : undefined;
	if (!bookPath || !bookXml) {
		throw new Error(
			byName.has('content.xml')
				? 'This looks like an OpenDocument spreadsheet (.ods). Save it as .xlsx first.'
				: "This isn't an Excel workbook: it has no workbook part.",
		);
	}
	const book = asNode(parseXml(bookXml, bookPath).workbook) ?? {};
	const date1904 = /^(1|true)$/i.test(attr(asNode(book.workbookPr), 'date1904') ?? '');
	const rels = await readRels(bookPath);
	const relById = new Map(rels.map((rel) => [rel.id, rel]));

	const sheetNodes = asList(asNode(book.sheets)?.sheet);
	const sheetParts = sheetNodes.map((node) => relById.get(attr(node, 'id') ?? ''));
	const sheets: SheetInfo[] = sheetNodes.map((node, n) => {
		const type = sheetParts[n]?.type ?? '';
		const state = attr(node, 'state');
		return {
			name: attr(node, 'name') ?? `Sheet${n + 1}`,
			state: state === 'hidden' || state === 'veryHidden' ? state : 'visible',
			kind: /\/worksheet$/.test(type) ? 'worksheet' : /\/chartsheet$/.test(type) ? 'chartsheet' : 'other',
		};
	});

	// Shared strings.
	const stringsPath = rels.find((rel) => /\/sharedStrings$/.test(rel.type))?.target;
	const stringsXml = stringsPath ? await readPart(stringsPath) : undefined;
	const sharedStrings = stringsXml
		? asList(asNode(parseXml(stringsXml, stringsPath!).sst)?.si).map(stringItem)
		: [];

	// Number formats by style index.
	const stylesPath = rels.find((rel) => /\/styles$/.test(rel.type))?.target;
	const stylesXml = stylesPath ? await readPart(stylesPath) : undefined;
	const styleFormats: string[] = [];
	if (stylesXml) {
		const styles = asNode(parseXml(stylesXml, stylesPath!).styleSheet);
		const custom = new Map<number, string>();
		for (const fmt of asList(asNode(styles?.numFmts)?.numFmt)) {
			custom.set(Number(attr(fmt, 'numFmtId')), attr(fmt, 'formatCode') ?? 'General');
		}
		for (const xf of asList(asNode(styles?.cellXfs)?.xf)) {
			const id = Number(attr(xf, 'numFmtId') ?? 0);
			styleFormats.push(custom.get(id) ?? BUILTIN_FORMATS[id] ?? 'General');
		}
	}

	return {
		sheets,
		date1904,
		async readSheet(index: number): Promise<Sheet> {
			const info = sheets[index];
			const part = sheetParts[index];
			if (!info || !part) throw new Error('That sheet is missing from the workbook.');
			if (info.kind !== 'worksheet') {
				return { name: info.name, rows: [], merges: [], date1904 };
			}
			const xml = await readPart(part.target);
			if (xml === undefined) throw new Error(`The workbook is damaged: the sheet "${info.name}" is missing.`);
			return parseSheet(xml, info.name, { sharedStrings, styleFormats, date1904 });
		},
	};
}

interface SheetContext {
	sharedStrings: string[];
	styleFormats: string[];
	date1904: boolean;
}

const ISO_DATE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** Parse a worksheet part into cells. Exported for tests. */
export function parseSheet(xml: string, name: string, context: SheetContext): Sheet {
	const root = asNode(parseXml(xml, name).worksheet) ?? {};
	const rows: (Cell | undefined)[][] = [];
	const { sharedStrings, styleFormats, date1904 } = context;
	const isDate = new Map<string, boolean>();
	const dateFormat = (code: string) => {
		let known = isDate.get(code);
		if (known === undefined) isDate.set(code, (known = isDateFormat(code)));
		return known;
	};

	let rowIndex = -1;
	for (const row of asList(asNode(root.sheetData)?.row)) {
		const r = Number(attr(row, 'r'));
		rowIndex = Number.isInteger(r) && r > 0 ? r - 1 : rowIndex + 1;
		let colIndex = -1;
		const cells: (Cell | undefined)[] = [];
		for (const c of asList(row.c)) {
			const ref = parseRef(attr(c, 'r') ?? '');
			colIndex = ref ? ref.col : colIndex + 1;
			const type = attr(c, 't') ?? 'n';
			const raw = c.v === undefined ? undefined : decodeXml(textOf(c.v));
			const format = styleFormats[Number(attr(c, 's') ?? 0)] ?? 'General';
			let cell: Cell | undefined;
			if (type === 's') {
				const text = raw === undefined ? undefined : sharedStrings[Number(raw)];
				if (text !== undefined) cell = { t: 's', v: text, z: format };
			} else if (type === 'inlineStr') {
				if (c.is !== undefined) cell = { t: 's', v: stringItem(c.is), z: format };
				else if (raw !== undefined) cell = { t: 's', v: unescapeOoxml(raw), z: format };
			} else if (type === 'str') {
				if (raw !== undefined) cell = { t: 's', v: unescapeOoxml(raw), z: format };
			} else if (type === 'b') {
				if (raw !== undefined) cell = { t: 'b', v: raw.trim() === '1' || raw.trim() === 'true' };
			} else if (type === 'e') {
				if (raw !== undefined) cell = { t: 'e', v: raw };
			} else if (type === 'd') {
				const match = raw === undefined ? null : ISO_DATE.exec(raw.trim());
				const serial = match
					? partsToSerial(
							Number(match[1]),
							Number(match[2]),
							Number(match[3]),
							Number(match[4] ?? 0),
							Number(match[5] ?? 0),
							Number(match[6] ?? 0),
							Number((match[7] ?? '0').slice(0, 3).padEnd(3, '0')),
							date1904,
						)
					: undefined;
				if (serial !== undefined) {
					const code = dateFormat(format) ? format : match![4] ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd';
					cell = { t: 'd', v: serial, z: code };
				} else if (raw !== undefined) cell = { t: 's', v: raw, z: format };
			} else if (raw !== undefined && raw.trim() !== '') {
				const value = Number(raw);
				if (Number.isFinite(value)) cell = { t: dateFormat(format) ? 'd' : 'n', v: value, z: format };
				else cell = { t: 's', v: raw, z: format };
			}
			if (cell) cells[colIndex] = cell;
		}
		if (cells.length) rows[rowIndex] = cells;
	}

	const merges = asList(asNode(root.mergeCells)?.mergeCell)
		.map((m) => parseRange(attr(m, 'ref') ?? ''))
		.filter((m): m is Range => m !== undefined);
	return { name, rows, merges, date1904 };
}

// ---------------------------------------------------------------------------------------------
// Exporting a sheet

export type ValueMode = 'raw' | 'display';

export interface TableOptions {
	/** Raw values (numbers as numbers, dates as ISO 8601) or text as Excel displays it. */
	values?: ValueMode;
	/** Copy a merged range's value into every cell of the range. */
	fillMerged?: boolean;
}

export interface Table {
	/** Cells of the used range: from the first row and column with a value to the last. */
	rows: (Cell | undefined)[][];
	/** Position of the used range on the sheet. */
	range: Range | undefined;
	date1904: boolean;
}

/** The used range of a sheet, as a dense grid. */
export function sheetTable(sheet: Sheet, options: TableOptions = {}): Table {
	let grid = sheet.rows;
	if (options.fillMerged && sheet.merges.length) {
		grid = sheet.rows.map((row) => (row ? [...row] : row));
		for (const m of sheet.merges) {
			const value = sheet.rows[m.r1]?.[m.c1];
			if (!value) continue;
			for (let r = m.r1; r <= m.r2; r++) {
				const row = (grid[r] ??= []);
				for (let c = m.c1; c <= m.c2; c++) row[c] = value;
			}
		}
	}
	let r1 = Infinity;
	let r2 = -1;
	let c1 = Infinity;
	let c2 = -1;
	grid.forEach((row, r) => {
		if (!row) return;
		row.forEach((cell, c) => {
			if (!cell || (cell.t === 's' && cell.v === '')) return;
			if (r < r1) r1 = r;
			if (r > r2) r2 = r;
			if (c < c1) c1 = c;
			if (c > c2) c2 = c;
		});
	});
	if (r2 < 0) return { rows: [], range: undefined, date1904: sheet.date1904 };
	const rows: (Cell | undefined)[][] = [];
	for (let r = r1; r <= r2; r++) {
		const source = grid[r];
		const row: (Cell | undefined)[] = new Array(c2 - c1 + 1);
		if (source) for (let c = c1; c <= c2; c++) row[c - c1] = source[c];
		rows.push(row);
	}
	return { rows, range: { r1, c1, r2, c2 }, date1904: sheet.date1904 };
}

/** Raw numbers keep the 15 significant digits Excel works with (0.1 + 0.2 is 0.3). */
const rawNumber = (value: number) => Number(value.toPrecision(15));

/**
 * A cell as text: raw values (numbers, ISO dates with `dateSeparator` between date and time,
 * TRUE/FALSE) or as Excel displays them.
 */
export function cellText(
	cell: Cell | undefined,
	mode: ValueMode,
	date1904: boolean,
	dateSeparator = ' ',
): string {
	if (!cell) return '';
	switch (cell.t) {
		case 's':
			return mode === 'display' && cell.z ? formatText(cell.v, cell.z) : cell.v;
		case 'b':
			return cell.v ? 'TRUE' : 'FALSE';
		case 'e':
			return cell.v;
		case 'n':
			return mode === 'display'
				? formatNumber(cell.v, cell.z, date1904).trim()
				: formatGeneral(rawNumber(cell.v));
		case 'd':
			if (mode === 'display') return formatNumber(cell.v, cell.z, date1904).trim();
			return serialToIso(cell.v, dateKind(cell.z), date1904, dateSeparator) ?? formatGeneral(cell.v);
	}
}

/** A cell as a JSON value: numbers, booleans, ISO date strings, or text as displayed. */
export function cellJson(cell: Cell | undefined, mode: ValueMode, date1904: boolean): unknown {
	if (!cell) return null;
	if (mode === 'display') return cellText(cell, mode, date1904);
	if (cell.t === 'n') return rawNumber(cell.v);
	if (cell.t === 'b') return cell.v;
	// A date Excel can't show (before 1900, say) stays a number.
	if (cell.t === 'd') return serialToIso(cell.v, dateKind(cell.z), date1904, 'T') ?? rawNumber(cell.v);
	return cellText(cell, 'raw', date1904, 'T');
}

export interface CsvExportOptions extends TableOptions {
	delimiter?: string;
	/** Line ending between rows (line breaks inside cells are kept as they are). */
	eol?: string;
}

export function tableToCsv(table: Table, options: CsvExportOptions = {}): string {
	const { values = 'raw', delimiter = ',', eol = '\n' } = options;
	return serializeCsv(
		table.rows.map((row) => Array.from(row, (cell) => cellText(cell, values, table.date1904))),
		delimiter,
		eol,
	);
}

export interface JsonExportOptions extends TableOptions {
	/** Objects keyed by the first row, or arrays of values. */
	shape?: 'objects' | 'arrays';
	indent?: number;
}

/** Keys from a header row: blank cells take their column letter, repeats are numbered. */
export function headerKeys(cells: string[], firstColumn = 0): string[] {
	const seen = new Set<string>();
	return cells.map((cell, n) => {
		const base = cell.trim() || columnName(firstColumn + n);
		let key = base;
		for (let k = 2; seen.has(key); k++) key = `${base}_${k}`;
		seen.add(key);
		return key;
	});
}

export function tableToJson(table: Table, options: JsonExportOptions = {}): string {
	const { values = 'raw', shape = 'objects', indent = 2 } = options;
	const value = (cell: Cell | undefined) => cellJson(cell, values, table.date1904);
	if (shape === 'arrays')
		return JSON.stringify(
			table.rows.map((row) => Array.from(row, value)),
			null,
			indent,
		);
	const [head = [], ...body] = table.rows;
	const keys = headerKeys(
		Array.from(head, (cell) => cellText(cell, 'display', table.date1904)),
		table.range?.c1,
	);
	const records = body.map((row) => {
		const record: Record<string, unknown> = {};
		keys.forEach((key, n) => {
			// defineProperty keeps a "__proto__" header an ordinary key.
			Object.defineProperty(record, key, {
				value: value(row[n]),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		});
		return record;
	});
	return JSON.stringify(records, null, indent);
}

// ---------------------------------------------------------------------------------------------
// Writing

/** A value to write: text, number, boolean, a date (Excel serial and how to show it), or empty. */
export type WriteValue =
	string | number | boolean | null | { serial: number; kind: 'date' | 'datetime' | 'time' };

export interface WriteSheet {
	name: string;
	rows: WriteValue[][];
	/** Bold the first row and freeze it while scrolling. */
	header: boolean;
}

export const MAX_ROWS = 1_048_576;
export const MAX_COLUMNS = 16_384;
export const MAX_CELL_TEXT = 32_767;

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$|^-?\.\d+(?:[eE][+-]?\d+)?$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const ISO_LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z)?)?$/;

/** An ISO 8601 date, date-time (local or UTC "Z") or time as an Excel date; undefined otherwise. */
export function parseIsoDate(text: string): Extract<WriteValue, { serial: number }> | undefined {
	const match = ISO_LOCAL.exec(text);
	if (match) {
		const [, y, mo, d, h, mi, s = '0', frac = '0'] = match;
		const hours = Number(h ?? 0);
		const minutes = Number(mi ?? 0);
		const seconds = Number(s);
		if (hours > 23 || minutes > 59 || seconds > 59) return undefined;
		const serial = partsToSerial(
			Number(y),
			Number(mo),
			Number(d),
			hours,
			minutes,
			seconds,
			Number(frac.slice(0, 3).padEnd(3, '0')),
		);
		if (serial === undefined) return undefined;
		return { serial, kind: h === undefined ? 'date' : 'datetime' };
	}
	const time = TIME.exec(text);
	if (time) {
		const [, h, m, s = '0', frac = '0'] = time;
		if (Number(h) > 23 || Number(m) > 59 || Number(s) > 59) return undefined;
		const ms = Number(h) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(frac.padEnd(3, '0'));
		return { serial: ms / 86_400_000, kind: 'time' };
	}
	return undefined;
}

/** Digits that are an identifier rather than a quantity: 007, +44 20 7946 0000, a card number. */
export function looksLikeCode(text: string): boolean {
	return /^0\d+$/.test(text) || /^\+[\d\s()-]+$/.test(text) || (/^\d+$/.test(text) && text.length > 15);
}

/**
 * Guess a CSV field's type: numbers (not ones with leading zeros, a plus sign or more digits
 * than Excel keeps, which are identifiers), TRUE/FALSE, ISO dates and times; else text.
 */
export function detectValue(text: string): WriteValue {
	if (text === '') return null;
	if (NUMBER.test(text)) {
		const digits = text
			.replace(/^-/, '')
			.replace(/[eE].*$/, '')
			.replace('.', '')
			.replace(/^0+/, '');
		if (digits.length <= 15) return Number(text);
		return text;
	}
	if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
	return parseIsoDate(text) ?? text;
}

export interface ParseOptions {
	format: 'csv' | 'json';
	/** CSV field separator. */
	delimiter?: string;
	/** CSV: turn numbers, booleans and dates into typed cells. JSON: dates in strings. */
	detectTypes?: boolean;
	/** The first row holds column names (always so for JSON objects). */
	header?: boolean;
	/** Name for the sheet (JSON objects of arrays name their own). */
	name?: string;
}

/** Guess whether text is JSON or CSV, and CSV's delimiter from the first line. */
export function sniffFormat(text: string): { format: 'csv' | 'json'; delimiter: string } {
	const trimmed = text.trimStart();
	const format = trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'csv';
	const line = trimmed.split(/\r?\n|\r/, 1)[0] ?? '';
	const outside = line.replace(/"[^"]*"/g, '');
	const counts = [',', ';', '\t', '|'].map((d) => [d, outside.split(d).length - 1] as const);
	const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
	return { format, delimiter: best[1] > 0 ? best[0] : ',' };
}

function jsonCell(value: unknown, detect: boolean): WriteValue {
	if (value === null || value === undefined) return null;
	if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string') return detect ? (parseIsoDate(value) ?? value) : value;
	return JSON.stringify(value);
}

function jsonRows(
	data: unknown,
	detect: boolean,
	header: boolean,
): { rows: WriteValue[][]; header: boolean } {
	const items = Array.isArray(data) ? data : [data];
	if (items.length === 0) return { rows: [], header: false };
	if (items.every((item) => Array.isArray(item))) {
		return { rows: (items as unknown[][]).map((row) => row.map((v) => jsonCell(v, detect))), header };
	}
	if (items.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))) {
		const columns: string[] = [];
		const seen = new Set<string>();
		for (const item of items as Record<string, unknown>[]) {
			for (const key of Object.keys(item)) {
				if (!seen.has(key)) {
					seen.add(key);
					columns.push(key);
				}
			}
		}
		const rows = (items as Record<string, unknown>[]).map((item) =>
			columns.map((key) => (Object.hasOwn(item, key) ? jsonCell(item[key], detect) : null)),
		);
		return { rows: [columns, ...rows], header };
	}
	return { rows: items.map((item) => [jsonCell(item, detect)]), header: false };
}

/**
 * Turn CSV or JSON text into sheets to write. JSON may be an array of objects (keys become the
 * header row), an array of arrays, or an object whose values are such arrays (one sheet each).
 */
export function parseInput(text: string, options: ParseOptions): WriteSheet[] {
	const { format, delimiter = ',', detectTypes = true, header = true, name = 'Sheet1' } = options;
	if (text.trim() === '') return [];
	if (format === 'csv') {
		const fields = parseCsv(text, delimiter);
		// A column with codes such as 007 stays text throughout, so 104 next to it does too.
		const codes = new Set<number>();
		if (detectTypes) {
			for (const row of fields.slice(header ? 1 : 0)) {
				row.forEach((field, c) => {
					if (looksLikeCode(field)) codes.add(c);
				});
			}
		}
		const rows = fields.map((row, r) =>
			row.map((field, c): WriteValue => {
				if (field === '') return null;
				if (!detectTypes || (codes.has(c) && (r > 0 || !header))) return field;
				return detectValue(field);
			}),
		);
		return [{ name, rows, header }];
	}
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch (err) {
		throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
		const values = Object.values(data);
		if (values.length > 0 && values.every((v) => Array.isArray(v))) {
			return Object.entries(data as Record<string, unknown[]>).map(([key, value]) => ({
				name: key,
				...jsonRows(value, detectTypes, header),
			}));
		}
	}
	if (data === null || typeof data !== 'object') {
		throw new Error('Expected a JSON array of rows (objects or arrays), or an object of such arrays.');
	}
	return [{ name, ...jsonRows(data, detectTypes, header) }];
}

/** Make sheet names valid and unique: 31 characters at most, none of : \ / ? * [ ]. */
export function sheetNames(names: string[]): string[] {
	const used = new Set<string>();
	return names.map((raw, n) => {
		let base = raw
			.replace(/[:\\/?*[\]]/g, '_')
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001f]/g, '')
			.trim()
			.replace(/^'+|'+$/g, '')
			.slice(0, 31);
		if (!base) base = `Sheet${n + 1}`;
		if (base.toLowerCase() === 'history') base = 'History_';
		let name = base;
		for (let k = 2; used.has(name.toLowerCase()); k++) {
			const suffix = ` (${k})`;
			name = base.slice(0, 31 - suffix.length) + suffix;
		}
		used.add(name.toLowerCase());
		return name;
	});
}

const escapeXml = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Text for a cell: XML-escaped, with characters XML can't hold written as `_xHHHH_`. */
function cellXmlText(text: string): string {
	const safe = text
		// A literal "_x0041_" must not read back as "A".
		.replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1')
		// eslint-disable-next-line no-control-regex
		.replace(
			/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,
			(c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`,
		)
		.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
	// A raw CR would read back as a line feed; a character reference keeps it.
	return escapeXml(safe).replace(/\r/g, '&#13;');
}

/** The longest row's length (a loop: spreading a million rows into Math.max overflows the stack). */
export function widest(rows: readonly (readonly unknown[])[]): number {
	let width = 0;
	for (const row of rows) if (row.length > width) width = row.length;
	return width;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

// cellXfs: 0 normal, 1 bold, 2 date, 3 date-time, 4 time.
const STYLE = { normal: 0, bold: 1, date: 2, datetime: 3, time: 4 } as const;

const STYLES_XML = `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/><numFmt numFmtId="166" formatCode="hh:mm:ss"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Characters shown, counting wide (East Asian) characters twice. */
function displayWidth(text: string): number {
	let width = 0;
	for (const line of text.split('\n')) {
		const wide = line.match(
			/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/g,
		);
		width = Math.max(width, [...line].length + (wide?.length ?? 0));
	}
	return width;
}

function valueWidth(value: WriteValue): number {
	if (value === null) return 0;
	if (typeof value === 'string') return displayWidth(value);
	if (typeof value === 'number') return formatGeneral(value).length;
	if (typeof value === 'boolean') return 5;
	return value.kind === 'date' ? 10 : value.kind === 'time' ? 8 : 19;
}

interface Built {
	xml: string;
	truncated: number;
}

function sheetXml(sheet: WriteSheet, strings: Map<string, number>, selected: boolean): Built {
	const { rows, header } = sheet;
	if (rows.length > MAX_ROWS) {
		throw new Error(
			`"${sheet.name}" has ${rows.length.toLocaleString('en-GB')} rows; Excel's limit is ${MAX_ROWS.toLocaleString('en-GB')}.`,
		);
	}
	const width = widest(rows);
	if (width > MAX_COLUMNS) {
		throw new Error(
			`"${sheet.name}" has ${width.toLocaleString('en-GB')} columns; Excel's limit is ${MAX_COLUMNS.toLocaleString('en-GB')}.`,
		);
	}
	const columns = Array.from({ length: width }, (_, c) => columnName(c));
	const widths = new Array<number>(width).fill(0);
	let truncated = 0;
	const parts: string[] = [];
	rows.forEach((row, r) => {
		const bold = header && r === 0;
		let cells = '';
		row.forEach((value, c) => {
			const ref = `${columns[c]}${r + 1}`;
			widths[c] = Math.max(widths[c]!, valueWidth(value) + (bold ? 1 : 0));
			if (value === null || value === undefined) {
				if (bold) cells += `<c r="${ref}" s="${STYLE.bold}"/>`;
				return;
			}
			if (typeof value === 'number') {
				const s = bold ? ` s="${STYLE.bold}"` : '';
				cells += `<c r="${ref}"${s}><v>${Object.is(value, -0) ? 0 : value}</v></c>`;
			} else if (typeof value === 'boolean') {
				const s = bold ? ` s="${STYLE.bold}"` : '';
				cells += `<c r="${ref}"${s} t="b"><v>${value ? 1 : 0}</v></c>`;
			} else if (typeof value === 'object' && !bold) {
				cells += `<c r="${ref}" s="${STYLE[value.kind]}"><v>${value.serial}</v></c>`;
			} else {
				let text =
					typeof value === 'string' ? value : (serialToIso(value.serial, value.kind, false, ' ') ?? '');
				if (text.length > MAX_CELL_TEXT) {
					text = text.slice(0, MAX_CELL_TEXT);
					truncated++;
				}
				let index = strings.get(text);
				if (index === undefined) {
					index = strings.size;
					strings.set(text, index);
				}
				const s = bold ? ` s="${STYLE.bold}"` : '';
				cells += `<c r="${ref}"${s} t="s"><v>${index}</v></c>`;
			}
		});
		parts.push(`<row r="${r + 1}">${cells}</row>`);
	});
	const lastRow = Math.max(rows.length, 1);
	const dimension = width ? `A1:${columnName(width - 1)}${lastRow}` : 'A1';
	const freeze = header && rows.length > 1;
	const view = freeze
		? `<sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>`
		: `<sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}/>`;
	const cols = width
		? `<cols>${widths
				.map((w, c) => {
					const chars = Math.min(Math.max(w + 2, 8), 60);
					return `<col min="${c + 1}" max="${c + 1}" width="${(chars + 0.7109375).toFixed(4)}" customWidth="1"/>`;
				})
				.join('')}</cols>`
		: '';
	const xml =
		`${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
		`<dimension ref="${dimension}"/><sheetViews>${view}</sheetViews>` +
		`<sheetFormatPr defaultRowHeight="15"/>${cols}` +
		(parts.length ? `<sheetData>${parts.join('')}</sheetData>` : '<sheetData/>') +
		'<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
	return { xml, truncated };
}

export interface BuildResult {
	bytes: Uint8Array;
	warnings: string[];
}

/** Write sheets as an .xlsx workbook (its parts deflated, as Excel does). */
export async function buildXlsx(input: WriteSheet[]): Promise<BuildResult> {
	const sheets = input.length ? input : [{ name: 'Sheet1', rows: [], header: false }];
	const names = sheetNames(sheets.map((s) => s.name));
	const strings = new Map<string, number>();
	const encoder = new TextEncoder();
	const files: { name: string; data: Uint8Array }[] = [];
	let truncated = 0;
	const sheetFiles = sheets.map((sheet, n) => {
		const built = sheetXml({ ...sheet, name: names[n]! }, strings, n === 0);
		truncated += built.truncated;
		return { name: `xl/worksheets/sheet${n + 1}.xml`, data: encoder.encode(built.xml) };
	});
	const count = sheets.length;
	const contentTypes =
		`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
		'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
		'<Default Extension="xml" ContentType="application/xml"/>' +
		'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
		sheets
			.map(
				(_, n) =>
					`<Override PartName="/xl/worksheets/sheet${n + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
			)
			.join('') +
		'<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
		'<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
		'</Types>';
	const rootRels =
		`${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
		'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
		'</Relationships>';
	const workbook =
		`${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
		'<bookViews><workbookView activeTab="0"/></bookViews><sheets>' +
		names
			.map((name, n) => `<sheet name="${escapeXml(name)}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`)
			.join('') +
		'</sheets></workbook>';
	const bookRels =
		`${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
		sheets
			.map(
				(_, n) =>
					`<Relationship Id="rId${n + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`,
			)
			.join('') +
		`<Relationship Id="rId${count + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
		`<Relationship Id="rId${count + 2}" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>` +
		'</Relationships>';
	const total = sheets.reduce((sum, sheet) => sum + sheet.rows.reduce((n, row) => n + row.length, 0), 0);
	const sst: string[] = [];
	for (const text of strings.keys()) {
		const space = /^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : '';
		sst.push(`<si><t${space}>${cellXmlText(text)}</t></si>`);
	}
	const sharedStrings = `${XML_HEAD}<sst xmlns="${NS_MAIN}" count="${total}" uniqueCount="${strings.size}">${sst.join('')}</sst>`;

	files.push(
		{ name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
		{ name: '_rels/.rels', data: encoder.encode(rootRels) },
		{ name: 'xl/workbook.xml', data: encoder.encode(workbook) },
		{ name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(bookRels) },
		...sheetFiles,
		{ name: 'xl/styles.xml', data: encoder.encode(STYLES_XML) },
		{ name: 'xl/sharedStrings.xml', data: encoder.encode(sharedStrings) },
	);
	const warnings: string[] = [];
	if (truncated) {
		warnings.push(
			`${truncated} ${truncated === 1 ? 'cell was' : 'cells were'} longer than Excel's limit of 32,767 characters and ${truncated === 1 ? 'was' : 'were'} cut short.`,
		);
	}
	const entries = await Promise.all(
		files.map(async (file) => ({ ...file, deflated: await deflate(file.data) })),
	);
	return { bytes: createZip(entries), warnings };
}
