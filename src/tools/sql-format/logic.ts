import { format, type KeywordCase } from 'sql-formatter';
import { type Dialect } from './dialects';

export { DIALECTS, isDialect, SAMPLES, sampleFor, type Dialect } from './dialects';

export interface FormatSqlOptions {
	dialect?: Dialect;
	/** Case for keywords, data types and built-in functions. */
	keywordCase?: KeywordCase;
	/** Spaces per indent level, or 'tab'. */
	indent?: number | 'tab';
	/** Blank lines between statements. */
	linesBetweenQueries?: number;
}

/** sql-formatter's errors include a parser trace; keep what helps and say where. */
export function describeError(err: unknown, dialect: Dialect = 'sql'): string {
	const message = err instanceof Error ? err.message : String(err);
	const hint =
		dialect === 'sql'
			? ' If the SQL is written for a particular database, choose its dialect.'
			: ' Check the SQL, or try another dialect.';
	let match = /^Parse error: Unexpected "([^\n]*?)" at line (\d+) column (\d+)/.exec(message);
	if (match) {
		// The lexer stopped here; it quotes the next few characters.
		const quote = /^['"`[]/.test(match[1] ?? '') ? ' Is a closing quote missing?' : hint;
		return `Can't read the SQL at line ${match[2]}, column ${match[3]}, near “${match[1]!.trim()}”.${quote}`;
	}
	match = /^Parse error at token: ([^\n]*?) at line (\d+) column (\d+)/.exec(message);
	if (match) {
		if (match[1] === '«EOF»') {
			return `The SQL ends too soon (line ${match[2]}, column ${match[3]}). Is a closing bracket, quote or keyword missing?`;
		}
		return `Can't read the SQL at line ${match[2]}, column ${match[3]}: unexpected “${match[1]}”.${hint}`;
	}
	return message.split('\n')[0] ?? message;
}

/** Pretty-print SQL with sql-formatter. Empty input gives empty output. */
export function formatSql(sql: string, options: FormatSqlOptions = {}): string {
	if (sql.trim() === '') return '';
	const { dialect = 'sql', keywordCase = 'upper', indent = 2, linesBetweenQueries = 1 } = options;
	try {
		return format(sql, {
			language: dialect,
			keywordCase,
			dataTypeCase: keywordCase,
			functionCase: keywordCase,
			useTabs: indent === 'tab',
			tabWidth: indent === 'tab' ? 4 : indent,
			linesBetweenQueries,
		});
	} catch (err) {
		throw new Error(describeError(err, dialect));
	}
}

// ---------------------------------------------------------------------------------------------
// Minifier: a small lexer that knows each dialect's strings, quoted names and comments, so it
// never touches what is inside them, and only removes spaces where no two tokens can merge.

interface Lexicon {
	/** Backslash escapes inside '…' and "…" (MySQL family, BigQuery, Spark, Hive…). */
	backslash: boolean;
	/** `#` starts a line comment. */
	hashComment: boolean;
	/** `//` starts a line comment (Snowflake). */
	slashComment: boolean;
	/** `--` needs whitespace after it to start a comment (MySQL, MariaDB). */
	dashNeedsSpace: boolean;
	/** Block comments nest. */
	nested: boolean;
	/** `$tag$ … $tag$` strings. */
	dollar: boolean;
	/** `[name]` quoted identifiers. */
	brackets: boolean;
	/** Oracle `q'[…]'` strings. */
	qQuote: boolean;
	/** BigQuery `'''…'''` and `"""…"""` strings. */
	triple: boolean;
	/** PostgreSQL `E'…'` strings take backslash escapes. */
	eStrings: boolean;
	/** Client commands that must stay on a line of their own (`GO`, `DELIMITER`, SQL*Plus `/`). */
	command?: RegExp;
}

const MYSQL_LIKE = ['mysql', 'mariadb', 'singlestoredb', 'tidb'];

function lexicon(dialect: Dialect): Lexicon {
	const mysql = MYSQL_LIKE.includes(dialect);
	return {
		backslash: mysql || ['bigquery', 'spark', 'hive', 'clickhouse', 'n1ql'].includes(dialect),
		hashComment: mysql || dialect === 'bigquery',
		slashComment: dialect === 'snowflake',
		dashNeedsSpace: mysql,
		nested: ['sql', 'postgresql', 'redshift', 'transactsql', 'duckdb'].includes(dialect),
		dollar: ['postgresql', 'redshift', 'duckdb', 'snowflake'].includes(dialect),
		brackets: dialect === 'transactsql' || dialect === 'sqlite',
		qQuote: dialect === 'plsql',
		triple: dialect === 'bigquery',
		eStrings: dialect === 'postgresql' || dialect === 'redshift',
		command:
			dialect === 'transactsql'
				? /^GO(?:[ \t]+\d+)?[ \t]*(?=\r?\n|$)/i
				: mysql
					? /^DELIMITER[ \t]+\S+[ \t]*(?=\r?\n|$)/i
					: dialect === 'plsql'
						? /^\/[ \t]*(?=\r?\n|$)/
						: undefined,
	};
}

type PieceKind = 'code' | 'quoted' | 'command';
interface Piece {
	text: string;
	kind: PieceKind;
	/** Whitespace or a comment came before it; `'newline'` if that included a line break. */
	gap: 'none' | 'space' | 'newline';
}

const WORD = /[\p{L}\p{N}_$@#]/u;
const PUNCT = new Set(['(', ')', ',', ';']);

function position(text: string, index: number): string {
	const before = text.slice(0, index);
	const line = before.split('\n').length;
	return `line ${line}, column ${index - before.lastIndexOf('\n')}`;
}

/** Split SQL into code runs, quoted pieces and kept comments, dropping other comments. */
function lex(sql: string, lx: Lexicon): Piece[] {
	const pieces: Piece[] = [];
	let gap: Piece['gap'] = 'none';
	let lineStart = true;
	let i = 0;
	const push = (text: string, kind: PieceKind) => {
		const last = pieces[pieces.length - 1];
		if (kind === 'code' && gap === 'none' && last?.kind === 'code') last.text += text;
		else pieces.push({ text, kind, gap });
		gap = 'none';
		lineStart = false;
	};
	const space = (newline: boolean) => {
		if (newline) gap = 'newline';
		else if (gap === 'none') gap = 'space';
	};
	const prevChar = () => pieces[pieces.length - 1]?.text.slice(-1) ?? '';
	const atBoundary = () => gap !== 'none' || !WORD.test(prevChar());

	/** End of a quoted run that closes with `close`, where `close` doubled is an escape. */
	const scanQuoted = (start: number, open: number, close: string, backslash: boolean, what: string) => {
		let j = start + open;
		for (;;) {
			if (j >= sql.length) throw new Error(`Unterminated ${what} starting at ${position(sql, start)}.`);
			const c = sql.charAt(j);
			if (backslash && c === '\\') {
				j += 2;
				continue;
			}
			if (sql.startsWith(close, j)) {
				if (close.length === 1 && sql.charAt(j + 1) === close) {
					j += 2;
					continue;
				}
				return j + close.length;
			}
			j++;
		}
	};

	while (i < sql.length) {
		const c = sql.charAt(i);
		const next = sql.charAt(i + 1);

		if (c === '\n' || c === '\r') {
			space(true);
			lineStart = true;
			i++;
			continue;
		}
		if (/\s/.test(c)) {
			space(false);
			i++;
			continue;
		}
		if (lineStart && lx.command) {
			const match = lx.command.exec(sql.slice(i, i + 200));
			if (match) {
				pieces.push({ text: match[0].trim(), kind: 'command', gap });
				gap = 'none';
				i += match[0].length;
				continue;
			}
		}

		// Line comments.
		const dash = c === '-' && next === '-' && (!lx.dashNeedsSpace || /^(\s|$)/.test(sql.charAt(i + 2)));
		if (dash || (lx.hashComment && c === '#') || (lx.slashComment && c === '/' && next === '/')) {
			while (i < sql.length && sql.charAt(i) !== '\n' && sql.charAt(i) !== '\r') i++;
			space(false);
			continue;
		}
		// Block comments; optimiser hints (/*+ … */) and MySQL's /*! … */ are kept.
		if (c === '/' && next === '*') {
			const start = i;
			let depth = 1;
			let j = i + 2;
			while (depth > 0) {
				if (j >= sql.length) throw new Error(`Unterminated comment starting at ${position(sql, start)}.`);
				if (sql.startsWith('*/', j)) {
					depth--;
					j += 2;
				} else if (lx.nested && sql.startsWith('/*', j)) {
					depth++;
					j += 2;
				} else j++;
			}
			const third = sql.charAt(start + 2);
			if (third === '+' || third === '!') push(sql.slice(start, j), 'quoted');
			else space(/[\r\n]/.test(sql.slice(start, j)));
			i = j;
			continue;
		}

		// Strings and quoted names.
		if (lx.triple && (sql.startsWith("'''", i) || sql.startsWith('"""', i))) {
			const end = scanQuoted(i, 3, sql.slice(i, i + 3), true, 'string');
			push(sql.slice(i, end), 'quoted');
			i = end;
			continue;
		}
		if (lx.qQuote && (c === 'q' || c === 'Q') && next === "'" && atBoundary()) {
			const open = sql.charAt(i + 2);
			const close = { '[': ']', '{': '}', '(': ')', '<': '>' }[open] ?? open;
			const end = sql.indexOf(`${close}'`, i + 3);
			if (!open || end < 0) throw new Error(`Unterminated string starting at ${position(sql, i)}.`);
			push(sql.slice(i, end + 2), 'quoted');
			i = end + 2;
			continue;
		}
		if (c === "'" || c === '"') {
			const prefix = prevChar();
			const eString =
				lx.eStrings &&
				c === "'" &&
				gap === 'none' &&
				/[eE]/.test(prefix) &&
				!WORD.test(pieces[pieces.length - 1]?.text.slice(-2, -1) ?? '');
			const end = scanQuoted(i, 1, c, lx.backslash || eString, c === "'" ? 'string' : 'quoted name');
			// A prefix such as N'…', E'…' or x'…' stays attached to its string.
			if (gap === 'none' && WORD.test(prefix)) pieces[pieces.length - 1]!.text += sql.slice(i, end);
			else push(sql.slice(i, end), 'quoted');
			i = end;
			continue;
		}
		if (c === '`') {
			const end = scanQuoted(i, 1, '`', false, 'quoted name');
			push(sql.slice(i, end), 'quoted');
			i = end;
			continue;
		}
		if (lx.brackets && c === '[') {
			const end = scanQuoted(i, 1, ']', false, 'quoted name');
			push(sql.slice(i, end), 'quoted');
			i = end;
			continue;
		}
		if (lx.dollar && c === '$' && atBoundary()) {
			const tag = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(sql.slice(i, i + 100))?.[0];
			if (tag) {
				const end = sql.indexOf(tag, i + tag.length);
				if (end < 0) throw new Error(`Unterminated $-quoted string starting at ${position(sql, i)}.`);
				push(sql.slice(i, end + tag.length), 'quoted');
				i = end + tag.length;
				continue;
			}
		}
		push(c, 'code');
		i++;
	}
	return pieces;
}

/** Quotes and brackets close a token, so they never merge with what follows. */
const CLOSED = /['"`[\]{}]/;
const isOperator = (c: string) =>
	c !== '' && !WORD.test(c) && !PUNCT.has(c) && !CLOSED.test(c) && !/\s/.test(c);

/** Whether the gap between two pieces needs a space so they don't run together. */
function needsSpace(before: Piece, after: Piece, written: string): boolean {
	const a = before.text.slice(-1);
	const b = after.text.charAt(0);
	if (PUNCT.has(a) || PUNCT.has(b)) return false;
	if (before.kind === 'quoted' && before.text.startsWith('/*')) return true;
	if (after.kind === 'quoted' && after.text.startsWith('/*')) return true;
	const opA = before.kind === 'code' && isOperator(a);
	const opB = after.kind === 'code' && isOperator(b);
	// Two operators could merge into another one (`- -` → `--`, `/ *` → `/*`, `> =`…).
	if (opA && opB) return true;
	// PostgreSQL treats `@` and `#` as operator characters too: `@ -5` is not `@-5`.
	if ((/[@#]/.test(a) && opB) || (/[@#]/.test(b) && opA)) return true;
	// `1 .5` is not `1.5`, and `5. as` can't become `5.as`.
	if ((a === '.' && /\d\.$/.test(written) && WORD.test(b)) || (b === '.' && /\d/.test(a))) return true;
	return !(opA || opB);
}

/**
 * Minify SQL: drop comments (except optimiser hints and MySQL's `/*! … *\/`) and every space
 * that isn't needed, without changing strings, quoted names or the meaning of the code.
 */
export function minifySql(sql: string, dialect: Dialect = 'sql'): string {
	if (sql.trim() === '') return '';
	const pieces = lex(sql, lexicon(dialect));
	let out = '';
	pieces.forEach((piece, n) => {
		const previous = pieces[n - 1];
		if (previous) {
			if (piece.kind === 'command' || previous.kind === 'command') out += '\n';
			// Adjacent string literals on separate lines are one string in standard SQL.
			else if (piece.gap === 'newline' && previous.text.endsWith("'") && piece.text.startsWith("'"))
				out += '\n';
			else if (piece.gap !== 'none' && needsSpace(previous, piece, out)) out += ' ';
		}
		out += piece.text;
	});
	return out;
}

/** Count statements: semicolons outside strings and comments, plus a final one without. */
export function countStatements(sql: string, dialect: Dialect = 'sql'): number {
	if (sql.trim() === '') return 0;
	let count = 0;
	let open = false;
	for (const piece of lex(sql, lexicon(dialect))) {
		if (piece.kind === 'command') {
			if (open) count++;
			open = false;
			continue;
		}
		if (piece.kind === 'quoted') {
			open = true;
			continue;
		}
		for (const c of piece.text) {
			if (c === ';') {
				if (open) count++;
				open = false;
			} else open = true;
		}
	}
	return count + (open ? 1 : 0);
}
