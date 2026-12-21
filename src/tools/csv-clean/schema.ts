/**
 * Checks rows against a Table Schema (https://specs.frictionlessdata.io/table-schema/), and makes
 * one from the data. Pure functions, no DOM.
 */

export const TYPES = {
	string: 'Text',
	integer: 'Whole number',
	number: 'Number',
	boolean: 'Yes or no',
	date: 'Date',
	datetime: 'Date and time',
	email: 'Email',
	uri: 'Web address',
	uuid: 'UUID',
} as const;
/** The types offered on the page. Email, uri and uuid are formats of `string` in Table Schema. */
export type ColumnType = keyof typeof TYPES;

export interface Constraints {
	required?: boolean;
	unique?: boolean;
	minLength?: number;
	maxLength?: number;
	minimum?: number | string;
	maximum?: number | string;
	pattern?: string;
	enum?: (string | number | boolean)[];
}

export interface Field {
	name: string;
	type: ColumnType;
	/** For dates: `default` (ISO 8601), `any`, or a pattern such as %d/%m/%Y. */
	format?: string;
	decimalChar?: string;
	groupChar?: string;
	trueValues?: string[];
	falseValues?: string[];
	constraints: Constraints;
}

export interface Schema {
	fields: Field[];
	missingValues: string[];
}

export interface Issue {
	/** Position among the cleaned rows; −1 for problems with the columns themselves. */
	row: number;
	/** Position of the column, or −1. */
	column: number;
	name: string;
	value: string;
	message: string;
}

// ----- Values -----

const TRUE = ['true', 'yes', 'y', '1'];
const FALSE = ['false', 'no', 'n', '0'];
const EMAIL = /^[^\s@"(),:;<>[\\\]]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PARTS: Record<string, [name: string, pattern: string]> = {
	Y: ['year', '\\d{4}'],
	y: ['short', '\\d{2}'],
	m: ['month', '\\d{1,2}'],
	d: ['day', '\\d{1,2}'],
	H: ['hour', '\\d{1,2}'],
	M: ['minute', '\\d{2}'],
	S: ['second', '\\d{2}'],
};

/** Turn a pattern such as %d/%m/%Y into a regular expression with named parts. */
function datePattern(format: string): RegExp {
	const source = format.replace(/%(.)|[\\^$.*+?()[\]{}|]/g, (whole, letter?: string) => {
		if (!letter) return `\\${whole}`;
		if (letter === '%') return '%';
		const part = PARTS[letter];
		if (!part) throw new Error(`The date format “${format}” uses %${letter}, which Tooli can't read.`);
		return `(?<${part[0]}>${part[1]})`;
	});
	return new RegExp(`^${source}$`);
}

const ISO_DATE = datePattern('%Y-%m-%d');
const ISO_DATETIME =
	/^(?<year>\d{4})-(?<month>\d\d)-(?<day>\d\d)[T ](?<hour>\d\d):(?<minute>\d\d)(?::(?<second>\d\d)(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/;

/** A comparable number for a date that exists, or null. */
function readDate(text: string, pattern: RegExp): number | null {
	const parts = pattern.exec(text)?.groups;
	if (!parts) return null;
	const n = (name: string, fallback: number) => (parts[name] === undefined ? fallback : Number(parts[name]));
	const short = n('short', 0);
	const year = parts.year ? Number(parts.year) : parts.short ? short + (short < 69 ? 2000 : 1900) : 1970;
	const [month, day] = [n('month', 1), n('day', 1)];
	const [hour, minute, second] = [n('hour', 0), n('minute', 0), n('second', 0)];
	const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
	date.setUTCFullYear(year, month - 1, day);
	const real =
		date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60 && second < 61;
	return real ? date.getTime() : null;
}

type Reader = (
	text: string,
) => { ok: true; value: string | number | boolean } | { ok: false; message: string };

const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&');

/** How to read the values of a column: prepared once, then used for every row. */
function reader(field: Field): Reader {
	const fail = (message: string) => ({ ok: false as const, message });
	const good = (value: string | number | boolean) => ({ ok: true as const, value });
	switch (field.type) {
		case 'integer':
		case 'number': {
			const decimal = field.decimalChar ?? '.';
			const group = field.groupChar;
			const whole = group ? `(?:\\d{1,3}(?:${escape(group)}\\d{3})+|\\d+)` : '\\d+';
			const pattern =
				field.type === 'integer'
					? new RegExp(`^[+-]?${whole}$`)
					: new RegExp(
							`^[+-]?(?:${whole}(?:${escape(decimal)}\\d*)?|${escape(decimal)}\\d+)(?:[eE][+-]?\\d+)?$`,
						);
			return (text) => {
				if (!pattern.test(text))
					return fail(field.type === 'integer' ? 'Not a whole number' : 'Not a number');
				let plain = group ? text.replaceAll(group, '') : text;
				if (decimal !== '.') plain = plain.replace(decimal, '.');
				return good(Number(plain));
			};
		}
		case 'boolean': {
			const yes = new Set((field.trueValues ?? TRUE).map((v) => v.toLowerCase()));
			const no = new Set((field.falseValues ?? FALSE).map((v) => v.toLowerCase()));
			return (text) => {
				const value = text.toLowerCase();
				return yes.has(value) ? good(true) : no.has(value) ? good(false) : fail('Not yes or no');
			};
		}
		case 'date':
		case 'datetime': {
			const format = field.format && field.format !== 'default' ? field.format : undefined;
			const what = field.type === 'date' ? 'date' : 'date and time';
			if (format === 'any')
				return (text) => {
					const time = Date.parse(text);
					return Number.isNaN(time) ? fail(`Not a ${what}`) : good(time);
				};
			const pattern = format ? datePattern(format) : field.type === 'date' ? ISO_DATE : ISO_DATETIME;
			const shape = format ?? (field.type === 'date' ? 'YYYY-MM-DD' : 'YYYY-MM-DD hh:mm:ss');
			return (text) => {
				if (!pattern.test(text)) return fail(`Not a ${what} like ${shape}`);
				const time = readDate(text, pattern);
				return time === null ? fail('This date does not exist') : good(time);
			};
		}
		case 'email':
			return (text) => (EMAIL.test(text) ? good(text) : fail('Not an email address'));
		case 'uri':
			return (text) =>
				/^[a-z][a-z\d+.-]*:\S+$/i.test(text) && URL.canParse(text) ? good(text) : fail('Not a web address');
		case 'uuid':
			return (text) => (UUID.test(text) ? good(text) : fail('Not a UUID'));
		default:
			return good;
	}
}

/** Prepare every check of a column. Throws if the schema itself is wrong. */
function checker(field: Field): (text: string) => string[] {
	const read = reader(field);
	const { minLength, maxLength, minimum, maximum, pattern, enum: allowed } = field.constraints;
	let matches: RegExp | undefined;
	if (pattern !== undefined) {
		try {
			matches = new RegExp(`^(?:${pattern})$`, 'u');
		} catch {
			try {
				matches = new RegExp(`^(?:${pattern})$`);
			} catch {
				throw new Error(`The pattern for “${field.name}” is not a valid regular expression.`);
			}
		}
	}
	const limit = (value: number | string | undefined) => {
		if (value === undefined || typeof value === 'number') return value;
		const result = read(value);
		if (!result.ok || typeof result.value !== 'number')
			throw new Error(`The limit “${value}” for “${field.name}” does not fit its type.`);
		return result.value;
	};
	const numeric = ['integer', 'number', 'date', 'datetime'].includes(field.type);
	const [low, high] = numeric ? [limit(minimum), limit(maximum)] : [undefined, undefined];
	const values = allowed && new Set(allowed.map(String));
	const readable =
		allowed && (allowed.length > 6 ? `${allowed.slice(0, 6).join(', ')}…` : allowed.join(', '));
	return (text) => {
		const result = read(text);
		if (!result.ok) return [result.message];
		const problems: string[] = [];
		const { value } = result;
		if (typeof value === 'number') {
			if (low !== undefined && value < low) problems.push(`Less than ${minimum}`);
			if (high !== undefined && value > high) problems.push(`More than ${maximum}`);
		}
		const length = minLength === undefined && maxLength === undefined ? 0 : [...text].length;
		if (minLength !== undefined && length < minLength) problems.push(`Shorter than ${minLength} characters`);
		if (maxLength !== undefined && length > maxLength) problems.push(`Longer than ${maxLength} characters`);
		if (matches && !matches.test(text)) problems.push(`Does not match ${pattern}`);
		if (values && !values.has(text) && !values.has(String(value))) problems.push(`Not one of: ${readable}`);
		return problems;
	};
}

export interface Validation {
	issues: Issue[];
	/** All issues found, of which `issues` holds the first ones. */
	total: number;
	/** Rows with at least one issue. */
	badRows: number;
}

/**
 * Check a table. Fields are matched to columns by name; order does not matter. `rowNumber` says how
 * messages should refer to a row.
 */
export function validate(
	header: string[],
	rows: string[][],
	schema: Schema,
	{ limit = 1_000_000, rowNumber = (row: number) => row + 1 } = {},
): Validation {
	const issues: Issue[] = [];
	let total = 0;
	const add = (issue: Issue) => {
		total++;
		if (issues.length < limit) issues.push(issue);
	};
	const missing = new Set(schema.missingValues);
	const columns: {
		index: number;
		field: Field;
		check: (text: string) => string[];
		seen?: Map<string, number>;
	}[] = [];
	for (const field of schema.fields) {
		const check = checker(field);
		const index = header.indexOf(field.name);
		if (index === -1) {
			add({ row: -1, column: -1, name: field.name, value: '', message: 'This column is missing' });
			continue;
		}
		columns.push({ index, field, check, seen: field.constraints.unique ? new Map() : undefined });
	}
	const known = new Set(schema.fields.map((field) => field.name));
	header.forEach((name, column) => {
		if (!known.has(name))
			add({ row: -1, column, name, value: '', message: 'This column is not in the schema' });
	});
	let badRows = 0;
	rows.forEach((row, r) => {
		const before = total;
		for (const { index, field, check, seen } of columns) {
			const value = row[index] ?? '';
			const issue = (message: string) => add({ row: r, column: index, name: field.name, value, message });
			if (missing.has(value)) {
				if (field.constraints.required) issue('Required, but empty');
				continue;
			}
			for (const message of check(value)) issue(message);
			if (seen) {
				const first = seen.get(value);
				if (first === undefined) seen.set(value, r);
				else issue(`Must be unique, but row ${rowNumber(first)} has it too`);
			}
		}
		if (total > before) badRows++;
	});
	return { issues, total, badRows };
}

// ----- Making a schema from data -----

const GUESSES: Pick<Field, 'type' | 'format' | 'decimalChar' | 'groupChar'>[] = [
	{ type: 'integer' },
	{ type: 'number' },
	{ type: 'number', groupChar: ',' },
	{ type: 'number', groupChar: "'" },
	{ type: 'number', decimalChar: ',' },
	{ type: 'number', decimalChar: ',', groupChar: '.' },
	{ type: 'date' },
	{ type: 'datetime' },
	{ type: 'date', format: '%d.%m.%Y' },
	{ type: 'date', format: '%d/%m/%Y' },
	{ type: 'date', format: '%m/%d/%Y' },
	{ type: 'date', format: '%Y/%m/%d' },
	{ type: 'uuid' },
	{ type: 'email' },
	{ type: 'uri' },
	{ type: 'boolean', trueValues: ['true', 'yes'], falseValues: ['false', 'no'] } as Field,
];
/** How much of a column must fit a type for it to be the column's type; the rest are the errors. */
const FIT = 0.9;
const SAMPLE = 5000;

/** Codes such as 00123 or long card numbers are text: as numbers they would lose digits. */
const looksLikeCode = (text: string) =>
	/^[+-]?0\d/.test(text) || /^\+\d/.test(text) || /^\d{16,}$/.test(text);

/** Guess each column's type, and whether it is always filled in and never repeats. */
export function inferSchema(header: string[], rows: string[][]): Schema {
	const fields = header.map((name, index): Field => {
		const all = rows.map((row) => row[index] ?? '');
		const filled = all.filter((value) => value !== '');
		const sample = filled.slice(0, SAMPLE);
		const constraints: Constraints = {};
		if (all.length && filled.length === all.length) constraints.required = true;
		let guess: Omit<Field, 'name' | 'constraints'> = { type: 'string' };
		let best = 0;
		for (const candidate of sample.length ? GUESSES : []) {
			if (/integer|number/.test(candidate.type) && sample.some(looksLikeCode)) continue;
			const read = reader({ name, constraints: {}, ...candidate });
			const fits = sample.filter((value) => read(value).ok).length;
			if (fits > best && fits >= sample.length * FIT) [guess, best] = [candidate, fits];
		}
		const isKey =
			/(^|[\s_-])(id|uuid|key|code|no|number|nr|sku|email)$/i.test(name) || /[a-z]I[dD]$/.test(name);
		if (isKey && filled.length > 1 && new Set(filled).size === filled.length) constraints.unique = true;
		return { name, ...guess, constraints };
	});
	return { fields, missingValues: [''] };
}

// ----- Reading and writing Table Schema files -----

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Other names for the types, from older versions of the standard. */
const ALIASES: Record<string, ColumnType> = { year: 'integer', any: 'string', url: 'uri' };

/** Read a Table Schema, on its own or inside a data package's resource. */
export function parseSchema(text: string): Schema {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (err) {
		throw new Error(`The schema is not valid JSON: ${(err as Error).message}`);
	}
	if (isObject(json) && Array.isArray(json.resources)) json = (json.resources as unknown[])[0];
	if (isObject(json) && isObject(json.schema)) json = json.schema;
	if (!isObject(json) || !Array.isArray(json.fields))
		throw new Error(
			isObject(json) && (json.$schema || json.properties)
				? 'This is a JSON Schema. The CSV Cleaner uses Table Schema, a JSON file with a list of "fields".'
				: 'Not a Table Schema: it needs a list of "fields", each with a "name" and a "type".',
		);
	const primary = [json.primaryKey ?? []].flat();
	const fields = (json.fields as unknown[]).map((raw, i): Field => {
		if (!isObject(raw) || typeof raw.name !== 'string')
			throw new Error(`Field ${i + 1} of the schema has no "name".`);
		const given = String(raw.type ?? 'string');
		const format = typeof raw.format === 'string' ? raw.format : undefined;
		let type = (ALIASES[given] ?? given) as ColumnType;
		if (given === 'string' && format && ['email', 'uri', 'uuid'].includes(format))
			type = format as ColumnType;
		if (!Object.hasOwn(TYPES, type))
			throw new Error(
				`The type “${given}” of “${raw.name}” is not supported. Use one of: string, integer, number, boolean, date, datetime.`,
			);
		const constraints: Constraints = isObject(raw.constraints) ? { ...(raw.constraints as Constraints) } : {};
		// One column as the primary key must be filled in and unique. Several are only unique together.
		if (primary.includes(raw.name)) {
			constraints.required = true;
			if (primary.length === 1) constraints.unique = true;
		}
		if (constraints.enum !== undefined && !Array.isArray(constraints.enum))
			throw new Error(`The "enum" of “${raw.name}” must be a list.`);
		const field: Field = { name: raw.name, type, constraints };
		if (format && (type === 'date' || type === 'datetime')) field.format = format;
		for (const key of ['decimalChar', 'groupChar'] as const)
			if (typeof raw[key] === 'string') field[key] = raw[key];
		for (const key of ['trueValues', 'falseValues'] as const)
			if (Array.isArray(raw[key])) field[key] = raw[key].map(String);
		return field;
	});
	const missingValues = Array.isArray(json.missingValues) ? json.missingValues.map(String) : [''];
	return { fields, missingValues };
}

/** The schema as a Table Schema file. */
export function formatSchema(schema: Schema): string {
	const fields = schema.fields.map(({ name, type, format, constraints, ...rest }) => {
		const text = type === 'email' || type === 'uri' || type === 'uuid';
		const used = Object.fromEntries(
			Object.entries(constraints).filter(([, value]) => value !== undefined && value !== false),
		);
		return {
			name,
			type: text ? 'string' : type,
			...(text ? { format: type } : format && { format }),
			...rest,
			...(Object.keys(used).length && { constraints: used }),
		};
	});
	return `${JSON.stringify({ fields, missingValues: schema.missingValues }, null, 2)}\n`;
}

/** "a, b, c" for a list of allowed values, or /…/ for a pattern, as typed on the page. */
export function formatRule({ pattern, enum: allowed }: Constraints): string {
	if (pattern !== undefined) return `/${pattern}/`;
	return allowed?.join(', ') ?? '';
}

export function parseRule(text: string): Pick<Constraints, 'pattern' | 'enum'> {
	const trimmed = text.trim();
	if (!trimmed) return {};
	const pattern = /^\/([\s\S]+)\/$/.exec(trimmed);
	if (pattern) return { pattern: pattern[1] };
	return {
		enum: trimmed
			.split(',')
			.map((value) => value.trim())
			.filter(Boolean),
	};
}
