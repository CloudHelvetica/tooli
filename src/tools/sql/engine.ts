/**
 * DuckDB in WebAssembly, loaded on first use from this site (see vendorAssets in
 * astro.config.ts), and loading files into it as tables. Browser only.
 *
 * DuckDB reads CSV itself. Its JSON, Parquet, Excel and SQLite readers are extensions it would
 * download from extensions.duckdb.org, which this site never contacts: automatic extension
 * loading is switched off, and those formats are read here in JavaScript (hyparquet, the Excel
 * tool's reader, SQLite's own WebAssembly build) and handed to DuckDB as Arrow tables.
 */
import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { readBytes } from '~/lib/files';
import { url } from '~/lib/url';
import {
	gridToRows,
	normalizeRows,
	parseJsonRecords,
	quoteIdent,
	quoteString,
	sourceKind,
	tableName,
	type Row,
} from './logic';

export interface Engine {
	db: AsyncDuckDB;
	conn: AsyncDuckDBConnection;
}

let engine: Promise<Engine> | undefined;

/** Loads DuckDB once; `progress` gets the share of its WebAssembly downloaded (0–1). */
export function loadEngine(progress?: (fraction: number) => void): Promise<Engine> {
	engine ??= (async () => {
		const duckdb = await import('@duckdb/duckdb-wasm');
		const worker = new Worker(url('/vendor/duckdb/duckdb-browser-eh.worker.js'));
		const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
		await db.instantiate(url('/vendor/duckdb/duckdb-eh.wasm'), null, (p) => {
			if (p.bytesTotal) progress?.(p.bytesLoaded / p.bytesTotal);
		});
		const conn = await db.connect();
		// Never fetch extensions from the internet: everything stays on this device.
		await conn.query('SET autoinstall_known_extensions = false');
		await conn.query('SET autoload_known_extensions = false');
		return { db, conn };
	})().catch((error) => {
		engine = undefined;
		throw new Error(`DuckDB couldn’t start: ${error instanceof Error ? error.message : error}`);
	});
	return engine;
}

/** CSV files larger than this are queried in place (a view) rather than copied into memory. */
const CSV_IN_MEMORY = 256 * 1024 ** 2;
/** Rows inserted per Arrow batch. */
const BATCH = 50_000;

async function insertRows(conn: AsyncDuckDBConnection, name: string, records: Row[]) {
	if (!records.length) throw new Error('There are no rows to load.');
	const { tableFromJSON } = await import('apache-arrow');
	const { rows } = normalizeRows(records);
	for (let start = 0; start < rows.length; start += BATCH) {
		const batch = tableFromJSON(rows.slice(start, start + BATCH));
		await conn.insertArrowTable(batch, { name, create: start === 0 });
	}
}

/** Loads a file as one or more tables; returns their names. */
export async function loadFile(
	file: File,
	taken: Set<string>,
	status: (text: string) => void,
): Promise<string[]> {
	const head = await readBytes(file.slice(0, 16));
	const kind = sourceKind(file.name, head);
	if (!kind) throw new Error(`${file.name}: choose CSV, TSV, JSON, Parquet, Excel (.xlsx) or SQLite files.`);
	const { db, conn } = await loadEngine();
	const added: string[] = [];
	const name = (source: string) => {
		const n = tableName(source, taken);
		taken.add(n);
		added.push(n);
		return n;
	};

	if (kind === 'csv') {
		const table = name(file.name);
		const path = `${table}_${Date.now()}.${/\.tsv$|\.tab$/i.test(file.name) ? 'tsv' : 'csv'}`;
		const { DuckDBDataProtocol } = await import('@duckdb/duckdb-wasm');
		await db.registerFileHandle(path, file, DuckDBDataProtocol.BROWSER_FILEREADER, true);
		const what = file.size > CSV_IN_MEMORY ? 'VIEW' : 'TABLE';
		await conn.query(
			`CREATE ${what} ${quoteIdent(table)} AS SELECT * FROM read_csv_auto(${quoteString(path)})`,
		);
		return added;
	}

	if (kind === 'json') {
		status(`Reading ${file.name}…`);
		await insertRows(conn, name(file.name), parseJsonRecords(await file.text()));
		return added;
	}

	if (kind === 'parquet') {
		status(`Reading ${file.name}…`);
		const [{ parquetReadObjects }, { compressors }] = await Promise.all([
			import('hyparquet'),
			import('hyparquet-compressors'),
		]);
		const buffer = {
			byteLength: file.size,
			slice: (start: number, end?: number) => file.slice(start, end).arrayBuffer(),
		};
		const records = (await parquetReadObjects({ file: buffer, compressors })) as Row[];
		await insertRows(conn, name(file.name), records);
		return added;
	}

	if (kind === 'excel') {
		const { openWorkbook, sheetTable, cellJson } = await import('~/tools/excel/logic');
		const workbook = await openWorkbook(await readBytes(file));
		const base = file.name.replace(/\.[^.]+$/, '');
		for (let i = 0; i < workbook.sheets.length; i++) {
			status(`Reading ${file.name}: ${workbook.sheets[i].name}…`);
			const table = sheetTable(await workbook.readSheet(i));
			if (!table.rows.length) continue;
			const grid = table.rows.map((row) =>
				Array.from(row, (cell) => cellJson(cell, 'raw', workbook.date1904)),
			);
			const records = gridToRows(grid);
			if (!records.length) continue;
			const tableNameFor = workbook.sheets.length === 1 ? base : `${base} ${workbook.sheets[i].name}`;
			await insertRows(conn, name(tableNameFor), records);
		}
		if (!added.length) throw new Error(`${file.name}: every sheet is empty.`);
		return added;
	}

	// SQLite: every table and view.
	status(`Opening ${file.name}…`);
	const { default: init } = await import('@sqlite.org/sqlite-wasm');
	const sqlite3 = await init();
	const bytes = await readBytes(file);
	const db3 = new sqlite3.oo1.DB();
	try {
		const pointer = sqlite3.wasm.allocFromTypedArray(bytes);
		const { capi } = sqlite3;
		const rc = capi.sqlite3_deserialize(
			db3.pointer!,
			'main',
			pointer,
			bytes.length,
			bytes.length,
			capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
		);
		db3.checkRc(rc);
		const tables = db3.selectValues(
			"SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
		) as string[];
		if (!tables.length) throw new Error(`${file.name}: this database has no tables.`);
		for (const source of tables) {
			status(`Reading ${file.name}: ${source}…`);
			const records = db3.selectObjects(`SELECT * FROM ${quoteIdent(source)}`) as Row[];
			if (!records.length) continue;
			await insertRows(conn, name(source), records);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(
			/not a database|malformed/i.test(message) ? `${file.name} isn’t a readable SQLite database.` : message,
		);
	} finally {
		db3.close();
	}
	return added;
}

export interface TableInfo {
	name: string;
	rows: number;
	columns: { name: string; type: string }[];
}

/** The tables loaded so far, with their columns and row counts. */
export async function describeTables(): Promise<TableInfo[]> {
	const { conn } = await loadEngine();
	const result = await conn.query(
		"SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' ORDER BY table_name, ordinal_position",
	);
	const byTable = new Map<string, TableInfo>();
	for (const row of result.toArray()) {
		const { table_name, column_name, data_type } = row.toJSON() as Record<string, string>;
		let info = byTable.get(table_name);
		if (!info) byTable.set(table_name, (info = { name: table_name, rows: 0, columns: [] }));
		info.columns.push({ name: column_name, type: data_type });
	}
	for (const info of byTable.values()) {
		const count = await conn.query(`SELECT count(*) AS n FROM ${quoteIdent(info.name)}`);
		info.rows = Number(count.toArray()[0]?.toJSON().n ?? 0);
	}
	return [...byTable.values()];
}
