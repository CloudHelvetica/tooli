/**
 * Formats and minifies off the main thread, so a long SQL script doesn't freeze the page.
 */
import { countStatements, formatSql, minifySql, type Dialect, type FormatSqlOptions } from './logic';

export interface SqlRequest {
	id: number;
	sql: string;
	minify: boolean;
	options: FormatSqlOptions & { dialect: Dialect };
}

export interface SqlResponse {
	id: number;
	output?: string;
	/** Statements in the input, when they could be counted. */
	statements?: number;
	error?: string;
}

self.addEventListener('message', (event: MessageEvent<SqlRequest>) => {
	const { id, sql, minify, options } = event.data;
	try {
		const output = minify ? minifySql(sql, options.dialect) : formatSql(sql, options);
		let statements: number | undefined;
		try {
			statements = countStatements(sql, options.dialect);
		} catch {
			// The formatter accepted it; the count is only a nicety.
		}
		self.postMessage({ id, output, statements } satisfies SqlResponse);
	} catch (err) {
		self.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies SqlResponse);
	}
});
