/**
 * Infer a JSON Schema (draft 2020-12) and TypeScript types from one or more JSON samples.
 *
 * Every sample is folded into one "shape": per position in the document we count the values of
 * each JSON type we saw, and for objects how often each property was present. Required means
 * present every time; nullable means null was seen; several types make a union.
 */
import { parseJson } from '../json/logic';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface InferOptions {
	/** Name of the root type and the schema's title. */
	rootName?: string;
	declaration?: 'interface' | 'type';
	readonly?: boolean;
	/** Write nested objects in place instead of as named types ($defs in the schema). */
	inline?: boolean;
	/** Turn string properties with a few repeated values into enums. */
	enums?: boolean;
	/** Detect string formats such as date-time and email. */
	formats?: boolean;
}

export interface Inferred {
	schema: string;
	typescript: string;
	zod: string;
	go: string;
	samples: number;
	/** Declarations in the TypeScript. */
	types: number;
	/** Entries in the schema's $defs. */
	definitions: number;
}

// ---------------------------------------------------------------------------------------------
// Shapes

interface StringInfo {
	count: number;
	/** The format every string here has; null once they disagree or one has none. */
	format?: string | null;
	/** Distinct values and how often each was seen; null once there are too many. */
	values: Map<string, number> | null;
}
interface ObjectInfo {
	count: number;
	props: Map<string, Prop>;
}
interface Prop {
	/** How many of the objects had this property. */
	present: number;
	shape: Shape;
}
interface Shape {
	nulls: number;
	booleans: number;
	integers: number;
	/** Numbers with a fraction. */
	numbers: number;
	strings?: StringInfo;
	arrays?: { count: number; items: Shape };
	objects?: ObjectInfo;
}

const ENUM_MAX_VALUES = 10;
const ENUM_MAX_LENGTH = 40;

const newShape = (): Shape => ({ nulls: 0, booleans: 0, integers: 0, numbers: 0 });

function add(shape: Shape, value: JsonValue, formats: boolean): void {
	if (value === null) shape.nulls++;
	else if (typeof value === 'boolean') shape.booleans++;
	else if (typeof value === 'number') {
		if (Number.isInteger(value)) shape.integers++;
		else shape.numbers++;
	} else if (typeof value === 'string') {
		shape.strings ??= { count: 0, values: new Map() };
		const info = shape.strings;
		info.count++;
		if (formats && info.format !== null) {
			const format = detectFormat(value);
			info.format = info.format === undefined || info.format === format ? (format ?? null) : null;
		}
		if (info.values) {
			info.values.set(value, (info.values.get(value) ?? 0) + 1);
			if (info.values.size > ENUM_MAX_VALUES || value.length > ENUM_MAX_LENGTH) info.values = null;
		}
	} else if (Array.isArray(value)) {
		const info = (shape.arrays ??= { count: 0, items: newShape() });
		info.count++;
		for (const item of value) add(info.items, item, formats);
	} else {
		const info = (shape.objects ??= { count: 0, props: new Map() });
		info.count++;
		for (const key of Object.keys(value)) {
			let prop = info.props.get(key);
			if (!prop) {
				prop = { present: 0, shape: newShape() };
				info.props.set(key, prop);
			}
			prop.present++;
			add(prop.shape, value[key]!, formats);
		}
	}
}

// ---------------------------------------------------------------------------------------------
// String formats

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
	/^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL =
	/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** An absolute URI: a scheme and //host, or one of the schemes that go without slashes. */
const URI = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/?#]\S*|(?:mailto|urn|tel|data):\S+)$/i;

function validDate(year: string, month: string, day: string): boolean {
	const m = Number(month);
	const d = Number(day);
	if (m < 1 || m > 12 || d < 1) return false;
	const y = Number(year);
	const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
	return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

/** The JSON Schema format a string has, if it clearly has one. */
export function detectFormat(value: string): string | undefined {
	if (UUID.test(value)) return 'uuid';
	let match = DATE_TIME.exec(value);
	if (match) {
		const [, y, mo, d, h, mi, s, oh, om] = match;
		const time = Number(h) < 24 && Number(mi) < 60 && Number(s) <= 60;
		const offset = oh === undefined || (Number(oh) < 24 && Number(om) < 60);
		return validDate(y!, mo!, d!) && time && offset ? 'date-time' : undefined;
	}
	match = DATE.exec(value);
	if (match) return validDate(match[1]!, match[2]!, match[3]!) ? 'date' : undefined;
	if (EMAIL.test(value)) return 'email';
	if (IPV4.test(value)) return 'ipv4';
	if (URI.test(value)) {
		try {
			new URL(value);
			return 'uri';
		} catch {
			return undefined;
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// Samples

/** Where each top-level JSON value starts and ends, for input with several samples in a row. */
function splitValues(text: string): { start: number; end: number }[] {
	const spans: { start: number; end: number }[] = [];
	let i = 0;
	const n = text.length;
	const space = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t';
	for (;;) {
		while (i < n && (space(text[i]!) || text[i] === ',')) i++;
		if (i >= n) return spans;
		const start = i;
		const c = text[i]!;
		if (c === '{' || c === '[') {
			let depth = 0;
			for (; i < n; i++) {
				const ch = text[i];
				if (ch === '"') {
					for (i++; i < n && text[i] !== '"'; i++) if (text[i] === '\\') i++;
				} else if (ch === '{' || ch === '[') depth++;
				else if (ch === '}' || ch === ']') {
					depth--;
					if (depth === 0) {
						i++;
						break;
					}
				}
			}
		} else if (c === '"') {
			for (i++; i < n && text[i] !== '"'; i++) if (text[i] === '\\') i++;
			i++;
		} else {
			while (i < n && !space(text[i]!) && !'{["'.includes(text[i]!) && text[i] !== ',') i++;
		}
		spans.push({ start, end: Math.min(i, n) });
	}
}

/**
 * Read one JSON sample, or several one after another (JSON Lines, or separated by blank lines
 * or commas). Errors give the line and column in the whole input.
 */
export function parseSamples(text: string): JsonValue[] {
	if (text.trim() === '') throw new Error('Paste one or more JSON samples.');
	try {
		return [JSON.parse(text) as JsonValue];
	} catch {
		// Maybe several samples; see below.
	}
	const spans = splitValues(text);
	if (spans.length < 2) return [parseJson(text) as JsonValue];
	return spans.map(({ start, end }, index) => {
		const sample = text.slice(start, end);
		try {
			return JSON.parse(sample) as JsonValue;
		} catch {
			// Blank out what comes before, so the line and column refer to the whole input.
			const padded = text.slice(0, start).replace(/[^\n]/g, ' ') + sample;
			try {
				parseJson(padded);
			} catch (err) {
				throw new Error(`Sample ${index + 1}: ${err instanceof Error ? err.message : String(err)}`);
			}
			throw new Error(`Sample ${index + 1} isn't valid JSON.`);
		}
	});
}

// ---------------------------------------------------------------------------------------------
// Names

/** Built-in type names that a generated type must not shadow. */
const RESERVED = new Set(
	'Array Boolean Date Error Function Map Number Object Promise Partial Pick Omit Readonly ReadonlyArray Record Required Set String Symbol Exclude Extract NonNullable ReturnType Parameters InstanceType Uppercase Lowercase Capitalize Uncapitalize Awaited JSON Math RegExp Intl Element Node Event Response Request URL Blob File'.split(
		' ',
	),
);

/** PascalCase for a type name: "shipping_address" → "ShippingAddress". */
export function pascalCase(text: string): string {
	return text
		.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join('');
}

const IRREGULAR: Record<string, string> = {
	people: 'person',
	children: 'child',
	men: 'man',
	women: 'woman',
	mice: 'mouse',
	geese: 'goose',
	feet: 'foot',
	teeth: 'tooth',
	criteria: 'criterion',
	indices: 'index',
	matrices: 'matrix',
	vertices: 'vertex',
};
const NOT_PLURAL = /(?:ss|us|is|series|species|news)$/i;

/** The name for one item of a list: "categories" → "category", "data" → "dataItem". */
export function singular(name: string): string {
	const match = /(\p{Lu}?[\p{Ll}\p{N}]*)$/u.exec(name);
	const word = match?.[1] ?? '';
	const stem = name.slice(0, name.length - word.length);
	const lower = word.toLowerCase();
	const keepCase = (replacement: string) =>
		word.charAt(0) === word.charAt(0).toUpperCase()
			? replacement.charAt(0).toUpperCase() + replacement.slice(1)
			: replacement;
	if (Object.hasOwn(IRREGULAR, lower)) return stem + keepCase(IRREGULAR[lower]!);
	if (word.length > 3 && !NOT_PLURAL.test(word)) {
		if (/[^aeiou]ies$/i.test(word) && !/(movies|cookies|calories|zombies|pies)$/i.test(word))
			return `${stem}${word.slice(0, -3)}y`;
		if (/(?:ss|x|ch|sh|zz|us)es$/i.test(word)) return stem + word.slice(0, -2);
		if (/[^s]s$/i.test(word)) return stem + word.slice(0, -1);
	}
	return `${name}Item`;
}

/** Whether a property name can be written without quotes. */
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

// ---------------------------------------------------------------------------------------------
// Generation

interface Context {
	options: Required<InferOptions>;
	/** Name per object position, when nested types are named. */
	names: Map<ObjectInfo, string>;
	/** Named object positions, in the order they are written. */
	order: ObjectInfo[];
	used: Set<string>;
	/** Object positions grouped by structure. */
	groups: Map<string, { hints: string[]; infos: ObjectInfo[]; parent?: ObjectInfo }>;
	signatures: WeakMap<Shape, string>;
}

/** A canonical description of a shape, to spot the same structure in two places. */
function signature(shape: Shape, ctx: Context): string {
	let sig = ctx.signatures.get(shape);
	if (sig !== undefined) return sig;
	const parts: string[] = [];
	if (shape.nulls) parts.push('null');
	if (shape.booleans) parts.push('boolean');
	if (shape.numbers) parts.push('number');
	else if (shape.integers) parts.push('integer');
	if (shape.strings)
		parts.push(`string:${shape.strings.format ?? ''}:${enumValues(shape, ctx)?.join('\u0001') ?? ''}`);
	if (shape.arrays) parts.push(`array<${signature(shape.arrays.items, ctx)}>`);
	if (shape.objects) parts.push(objectSignature(shape.objects, ctx));
	sig = parts.join('|');
	ctx.signatures.set(shape, sig);
	return sig;
}

function objectSignature(info: ObjectInfo, ctx: Context): string {
	const props = [...info.props].map(
		([key, prop]) =>
			`${JSON.stringify(key)}${prop.present < info.count ? '?' : ''}:${signature(prop.shape, ctx)}`,
	);
	return `{${props.join(',')}}`;
}

/** The enum values for a string position, if it qualifies. */
function enumValues(shape: Shape, ctx: Context): string[] | undefined {
	const info = shape.strings;
	if (!ctx.options.enums || !info?.values || info.format) return undefined;
	if (shape.booleans || shape.integers || shape.numbers || shape.arrays || shape.objects) return undefined;
	const distinct = info.values.size;
	// A small set with repeats; a single value only if seen at least three times.
	if (distinct === 0 || distinct > ENUM_MAX_VALUES || info.count <= distinct) return undefined;
	if (distinct === 1 && info.count < 3) return undefined;
	return [...info.values.keys()];
}

function uniqueName(hint: string, parent: string, ctx: Context): string {
	let base = pascalCase(hint);
	if (base === '' || /^\p{N}/u.test(base)) base = `${parent}${base}`;
	if (base === '') base = 'Item';
	let name = base;
	if (ctx.used.has(name) || RESERVED.has(name)) name = `${parent}${base}`;
	for (let n = 2; ctx.used.has(name) || RESERVED.has(name); n++) name = `${base}${n}`;
	ctx.used.add(name);
	return name;
}

/** First pass: group object positions with the same structure, with the names they suggest. */
function collect(shape: Shape, hint: string, parent: ObjectInfo | undefined, ctx: Context): void {
	if (shape.objects && shape.objects.props.size > 0) {
		const info = shape.objects;
		const sig = objectSignature(info, ctx);
		let group = ctx.groups.get(sig);
		const seen = group !== undefined;
		if (!group) {
			group = { hints: [], infos: [], parent };
			ctx.groups.set(sig, group);
		}
		group.hints.push(pascalCase(hint));
		group.infos.push(info);
		if (!seen) for (const [key, prop] of info.props) collect(prop.shape, key, info, ctx);
	}
	if (shape.arrays) collect(shape.arrays.items, singular(pascalCase(hint) || 'Item'), parent, ctx);
}

/** The words two or more names end with: ShippingAddress, BillingAddress → Address. */
export function commonSuffix(names: readonly string[]): string {
	const words = names.map((name) => name.split(/(?=\p{Lu})/u));
	const shortest = Math.min(...words.map((w) => w.length));
	const suffix: string[] = [];
	for (let k = 1; k <= shortest; k++) {
		const word = words[0]![words[0]!.length - k]!;
		if (!words.every((w) => w[w.length - k] === word)) break;
		suffix.unshift(word);
	}
	return suffix.join('');
}

/** Second pass: one name per structure, in the order structures first appear. */
function nameGroups(ctx: Context): void {
	for (const group of ctx.groups.values()) {
		const existing = ctx.names.get(group.infos[0]!);
		const parent = group.parent ? (ctx.names.get(group.parent) ?? '') : ctx.options.rootName;
		const name = existing ?? uniqueName(commonSuffix(group.hints) || group.hints[0]!, parent, ctx);
		for (const info of group.infos) ctx.names.set(info, name);
		if (!existing) ctx.order.push(group.infos[0]!);
	}
}

// JSON Schema ---------------------------------------------------------------------------------

/** Whether a position only ever held objects, with at least one property. */
const isPureObject = (shape: Shape) =>
	shape.objects !== undefined && shape.objects.props.size > 0 && typeList(shape, false).length === 0;

type Schema = Record<string, unknown>;

function typeList(shape: Shape, withObject: boolean): string[] {
	const types: string[] = [];
	if (withObject && shape.objects) types.push('object');
	if (shape.arrays) types.push('array');
	if (shape.strings) types.push('string');
	if (shape.numbers) types.push('number');
	else if (shape.integers) types.push('integer');
	if (shape.booleans) types.push('boolean');
	if (shape.nulls) types.push('null');
	return types;
}

function schemaFor(shape: Shape, ctx: Context, root = false): Schema {
	const named = !root && shape.objects ? ctx.names.get(shape.objects) : undefined;
	if (named) {
		// A reference for the object part, alongside whatever else this position can be. Only a
		// root that is always an object carries the root name, and it lives at # itself.
		const ref = { $ref: named === ctx.options.rootName ? '#' : `#/$defs/${named}` };
		const rest =
			typeList(shape, false).length > 0 ? schemaFor({ ...shape, objects: undefined }, ctx) : undefined;
		return rest ? { anyOf: [ref, rest] } : ref;
	}
	const types = typeList(shape, true);
	if (types.length === 0) return {};
	const schema: Schema = { type: types.length === 1 ? types[0] : types };
	const strings = shape.strings;
	if (strings?.format) schema.format = strings.format;
	const values = enumValues(shape, ctx);
	if (values) schema.enum = shape.nulls ? [...values, null] : values;
	if (shape.objects) Object.assign(schema, objectSchema(shape.objects, ctx));
	if (shape.arrays) {
		const items = schemaFor(shape.arrays.items, ctx);
		if (Object.keys(items).length > 0) schema.items = items;
	}
	return schema;
}

function objectSchema(info: ObjectInfo, ctx: Context): Schema {
	if (info.props.size === 0) return {};
	const properties: Schema = Object.create(null);
	const required: string[] = [];
	for (const [key, prop] of info.props) {
		properties[key] = schemaFor(prop.shape, ctx);
		if (prop.present === info.count) required.push(key);
	}
	return required.length > 0 ? { properties, required } : { properties };
}

function buildSchema(root: Shape, ctx: Context): Schema {
	const schema: Schema = {
		$schema: 'https://json-schema.org/draft/2020-12/schema',
		title: ctx.options.rootName,
		...schemaFor(root, ctx, isPureObject(root)),
	};
	const defs: Schema = Object.create(null);
	for (const info of ctx.order) {
		const name = ctx.names.get(info)!;
		if (name !== ctx.options.rootName) defs[name] = { type: 'object', ...objectSchema(info, ctx) };
	}
	if (Object.keys(defs).length > 0) schema.$defs = defs;
	return schema;
}

// TypeScript ----------------------------------------------------------------------------------

const INDENT = '  ';

/** A TypeScript type for a shape, and whether it is a union (so `[]` needs brackets). */
function tsType(shape: Shape, depth: number, ctx: Context): { text: string; union: boolean } {
	const parts: string[] = [];
	if (shape.objects) {
		const info = shape.objects;
		parts.push(
			info.props.size === 0
				? 'Record<string, unknown>'
				: (ctx.names.get(info) ?? objectLiteral(info, depth, ctx)),
		);
	}
	if (shape.arrays) {
		const item = shape.arrays.items;
		const inner =
			typeList(item, true).length === 0 ? { text: 'unknown', union: false } : tsType(item, depth, ctx);
		// `readonly readonly T[][]` isn't valid: a readonly array inside one needs brackets too.
		const element = inner.union || inner.text.startsWith('readonly ') ? `(${inner.text})` : inner.text;
		parts.push(`${ctx.options.readonly ? 'readonly ' : ''}${element}[]`);
	}
	if (shape.strings) {
		const values = enumValues(shape, ctx);
		parts.push(...(values ? values.map((v) => JSON.stringify(v)) : ['string']));
	}
	if (shape.integers || shape.numbers) parts.push('number');
	if (shape.booleans) parts.push('boolean');
	if (shape.nulls) parts.push('null');
	if (parts.length === 0) return { text: 'unknown', union: false };
	return { text: parts.join(' | '), union: parts.length > 1 };
}

function members(info: ObjectInfo, depth: number, ctx: Context): string[] {
	const pad = INDENT.repeat(depth + 1);
	return [...info.props].map(([key, prop]) => {
		const name = IDENTIFIER.test(key) ? key : JSON.stringify(key);
		const optional = prop.present < info.count ? '?' : '';
		const readonly = ctx.options.readonly ? 'readonly ' : '';
		return `${pad}${readonly}${name}${optional}: ${tsType(prop.shape, depth + 1, ctx).text};`;
	});
}

function objectLiteral(info: ObjectInfo, depth: number, ctx: Context): string {
	return `{\n${members(info, depth, ctx).join('\n')}\n${INDENT.repeat(depth)}}`;
}

function buildTypes(root: Shape, ctx: Context): string {
	const { declaration, rootName } = ctx.options;
	const blocks: string[] = [];
	const rootIsObject = root.objects && ctx.names.get(root.objects) === rootName;
	if (!rootIsObject) blocks.push(`export type ${rootName} = ${tsType(root, 0, ctx).text};`);
	for (const info of ctx.order) {
		const name = ctx.names.get(info)!;
		const body = members(info, 0, ctx).join('\n');
		blocks.push(
			declaration === 'interface'
				? `export interface ${name} {\n${body}\n}`
				: `export type ${name} = {\n${body}\n};`,
		);
	}
	return `${blocks.join('\n\n')}\n`;
}

// Zod ---------------------------------------------------------------------------------------

const ZOD_FORMATS: Record<string, string> = {
	'date-time': '.datetime({ offset: true })',
	date: '.date()',
	email: '.email()',
	uri: '.url()',
	uuid: '.uuid()',
	ipv4: '.ip({ version: "v4" })',
};

/** The names of the named objects a shape refers to, directly or through arrays. */
function references(shape: Shape, ctx: Context, out: Set<string>): void {
	if (shape.objects) {
		const name = ctx.names.get(shape.objects);
		if (name) out.add(name);
		else for (const prop of shape.objects.props.values()) references(prop.shape, ctx, out);
	}
	if (shape.arrays) references(shape.arrays.items, ctx, out);
}

/** Named objects ordered so each comes after the ones it uses, as `const`s need. */
function dependencyOrder(ctx: Context): ObjectInfo[] {
	const byName = new Map(ctx.order.map((info) => [ctx.names.get(info)!, info]));
	const done = new Set<ObjectInfo>();
	const out: ObjectInfo[] = [];
	const visit = (info: ObjectInfo) => {
		if (done.has(info)) return;
		done.add(info);
		const refs = new Set<string>();
		for (const prop of info.props.values()) references(prop.shape, ctx, refs);
		for (const ref of refs) {
			const dep = byName.get(ref);
			if (dep) visit(dep);
		}
		out.push(info);
	};
	for (const info of ctx.order) visit(info);
	return out;
}

const schemaName = (name: string) => `${name}Schema`;

function zodType(shape: Shape, depth: number, ctx: Context): string {
	const parts: string[] = [];
	if (shape.objects) {
		const info = shape.objects;
		const named = ctx.names.get(info);
		parts.push(
			info.props.size === 0
				? 'z.record(z.string(), z.unknown())'
				: named
					? schemaName(named)
					: zodObject(info, depth, ctx),
		);
	}
	if (shape.arrays) {
		const item = shape.arrays.items;
		parts.push(`z.array(${typeList(item, true).length === 0 ? 'z.unknown()' : zodType(item, depth, ctx)})`);
	}
	if (shape.strings) {
		const values = enumValues(shape, ctx);
		if (values) parts.push(`z.enum([${values.map((v) => JSON.stringify(v)).join(', ')}])`);
		else parts.push(`z.string()${(shape.strings.format && ZOD_FORMATS[shape.strings.format]) || ''}`);
	}
	if (shape.numbers) parts.push('z.number()');
	else if (shape.integers) parts.push('z.number().int()');
	if (shape.booleans) parts.push('z.boolean()');
	if (parts.length === 0) return shape.nulls ? 'z.null()' : 'z.unknown()';
	const base = parts.length === 1 ? parts[0]! : `z.union([${parts.join(', ')}])`;
	return shape.nulls ? `${base}.nullable()` : base;
}

function zodObject(info: ObjectInfo, depth: number, ctx: Context): string {
	const pad = INDENT.repeat(depth + 1);
	const lines = [...info.props].map(([key, prop]) => {
		const name = IDENTIFIER.test(key) ? key : JSON.stringify(key);
		const optional = prop.present < info.count ? '.optional()' : '';
		return `${pad}${name}: ${zodType(prop.shape, depth + 1, ctx)}${optional},`;
	});
	const object = `z.object({\n${lines.join('\n')}\n${INDENT.repeat(depth)}})`;
	return ctx.options.readonly ? `${object}.readonly()` : object;
}

function buildZod(root: Shape, ctx: Context): string {
	const { rootName } = ctx.options;
	const blocks = ["import { z } from 'zod';"];
	for (const info of dependencyOrder(ctx)) {
		const name = ctx.names.get(info)!;
		blocks.push(
			`export const ${schemaName(name)} = ${zodObject(info, 0, ctx)};\nexport type ${name} = z.infer<typeof ${schemaName(name)}>;`,
		);
	}
	const rootIsObject = root.objects && ctx.names.get(root.objects) === rootName;
	if (!rootIsObject)
		blocks.push(
			`export const ${schemaName(rootName)} = ${zodType(root, 0, ctx)};\nexport type ${rootName} = z.infer<typeof ${schemaName(rootName)}>;`,
		);
	return `${blocks.join('\n\n')}\n`;
}

// Go ------------------------------------------------------------------------------------------

const GO_INITIALISMS = new Set([
	'ACL',
	'API',
	'ASCII',
	'CPU',
	'CSS',
	'DNS',
	'EOF',
	'GUID',
	'HTML',
	'HTTP',
	'HTTPS',
	'ID',
	'IP',
	'JSON',
	'LHS',
	'QPS',
	'RAM',
	'RHS',
	'RPC',
	'SLA',
	'SMTP',
	'SQL',
	'SSH',
	'TCP',
	'TLS',
	'TTL',
	'UDP',
	'UI',
	'UID',
	'UUID',
	'URI',
	'URL',
	'UTF8',
	'VM',
	'XML',
	'XMPP',
	'XSRF',
	'XSS',
]);

/** An exported Go identifier: "user_id" → "UserID", "2fa" → "X2fa". */
export function goName(text: string): string {
	const words = text
		.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map((w) =>
			GO_INITIALISMS.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1),
		);
	let name = words.join('').replace(/[^\p{L}\p{N}_]/gu, '');
	if (!name) name = 'Field';
	if (/^\p{N}/u.test(name)) name = `X${name}`;
	return name;
}

interface GoContext {
	ctx: Context;
	imports: Set<string>;
}

function goType(shape: Shape, depth: number, g: GoContext, optional: boolean): string {
	const kinds = typeList(shape, true).filter((t) => t !== 'null');
	const nullable = shape.nulls > 0 || optional;
	if (kinds.length !== 1) return 'any';
	let t: string;
	switch (kinds[0]) {
		case 'object': {
			const info = shape.objects!;
			const named = g.ctx.names.get(info);
			t = info.props.size === 0 ? 'map[string]any' : named ? goName(named) : goStruct(info, depth, g);
			// Optional or nullable structs become pointers, so absence is distinguishable.
			return nullable && info.props.size > 0 ? `*${t}` : t;
		}
		case 'array': {
			const item = shape.arrays!.items;
			return `[]${typeList(item, true).length === 0 ? 'any' : goType(item, depth, g, false)}`;
		}
		case 'string':
			if (shape.strings?.format === 'date-time') {
				g.imports.add('time');
				t = 'time.Time';
			} else t = 'string';
			break;
		case 'integer':
			t = 'int64';
			break;
		case 'number':
			t = 'float64';
			break;
		case 'boolean':
			t = 'bool';
			break;
		default:
			t = 'any';
	}
	return shape.nulls ? `*${t}` : t;
}

function goFields(info: ObjectInfo, depth: number, g: GoContext): string[] {
	const pad = '\t'.repeat(depth + 1);
	const used = new Set<string>();
	const rows = [...info.props].map(([key, prop]) => {
		let name = goName(key);
		for (let n = 2; used.has(name); n++) name = `${goName(key)}${n}`;
		used.add(name);
		const optional = prop.present < info.count;
		const type = goType(prop.shape, depth + 1, g, optional);
		const tag = `\`json:"${key.replace(/[`"\\]/g, '')}${optional ? ',omitempty' : ''}"\``;
		return [name, type, tag] as const;
	});
	// gofmt aligns names, types and tags in columns (for single-line types).
	const nameWidth = Math.max(0, ...rows.map(([n]) => n.length));
	const typeWidth = Math.max(0, ...rows.filter(([, t]) => !t.includes('\n')).map(([, t]) => t.length));
	return rows.map(([name, type, tag]) =>
		type.includes('\n')
			? `${pad}${name.padEnd(nameWidth)} ${type} ${tag}`
			: `${pad}${name.padEnd(nameWidth)} ${type.padEnd(typeWidth)} ${tag}`,
	);
}

function goStruct(info: ObjectInfo, depth: number, g: GoContext): string {
	return `struct {\n${goFields(info, depth, g).join('\n')}\n${'\t'.repeat(depth)}}`;
}

function buildGo(root: Shape, ctx: Context): string {
	const g: GoContext = { ctx, imports: new Set() };
	const { rootName } = ctx.options;
	const blocks: string[] = [];
	const rootIsObject = root.objects && ctx.names.get(root.objects) === rootName;
	if (!rootIsObject) blocks.push(`type ${goName(rootName)} ${goType(root, 0, g, false).replace(/^\*/, '')}`);
	for (const info of ctx.order) {
		blocks.push(`type ${goName(ctx.names.get(info)!)} ${goStruct(info, 0, g)}`);
	}
	const body = blocks.join('\n\n');
	const imports = [...g.imports].sort();
	const header = [
		'package main',
		...(imports.length
			? [
					`import ${imports.length === 1 ? `"${imports[0]}"` : `(\n${imports.map((i) => `\t"${i}"`).join('\n')}\n)`}`,
				]
			: []),
	];
	return `${header.join('\n\n')}\n\n${body}\n`;
}

// ---------------------------------------------------------------------------------------------
// Entry point

/** Infer a schema and types from JSON text with one or more samples. */
export function inferFromText(text: string, options: InferOptions = {}): Inferred {
	return inferFromSamples(parseSamples(text), options);
}

export function inferFromSamples(samples: readonly JsonValue[], options: InferOptions = {}): Inferred {
	const rootName = pascalCase(options.rootName ?? '') || 'Root';
	const ctx: Context = {
		options: {
			rootName: /^\p{N}/u.test(rootName) ? `Root${rootName}` : rootName,
			declaration: options.declaration ?? 'interface',
			readonly: options.readonly ?? false,
			inline: options.inline ?? false,
			enums: options.enums ?? false,
			formats: options.formats ?? true,
		},
		names: new Map(),
		order: [],
		used: new Set(),
		groups: new Map(),
		signatures: new WeakMap(),
	};
	const root = newShape();
	for (const sample of samples) add(root, sample, ctx.options.formats);

	// The root's own name: an interface when the root is always an object, else a type alias.
	const name = ctx.options.rootName;
	ctx.used.add(name);
	if (isPureObject(root)) {
		const info = root.objects!;
		ctx.names.set(info, name);
		ctx.order.push(info);
		if (!ctx.options.inline) {
			ctx.groups.set(objectSignature(info, ctx), { hints: [name], infos: [info] });
			for (const [key, prop] of info.props) collect(prop.shape, key, info, ctx);
		}
	} else if (!ctx.options.inline) {
		if (root.objects) collect({ ...newShape(), objects: root.objects }, `${name}Object`, undefined, ctx);
		if (root.arrays) collect(root.arrays.items, singular(name), undefined, ctx);
	}
	nameGroups(ctx);

	const schema = buildSchema(root, ctx);
	const typescript = buildTypes(root, ctx);
	return {
		schema: `${JSON.stringify(schema, null, 2)}\n`,
		typescript,
		zod: buildZod(root, ctx),
		go: buildGo(root, ctx),
		samples: samples.length,
		types: typescript.match(/^export /gm)?.length ?? 0,
		definitions: Object.keys((schema.$defs as object | undefined) ?? {}).length,
	};
}

export const SAMPLE = `[
  {
    "id": "6f1c2a9e-8d3b-4c55-9a1e-2f7b8c9d0e11",
    "orderNumber": 1001,
    "status": "shipped",
    "placedAt": "2024-03-15T14:30:00Z",
    "customer": {
      "name": "Ada Lovelace",
      "email": "ada@example.com",
      "website": "https://example.com/ada"
    },
    "items": [
      { "sku": "NB-01", "title": "Notebook", "quantity": 3, "unitPrice": 4.5 },
      { "sku": "PN-12", "title": "Pens, blue", "quantity": 10, "unitPrice": 1.2, "giftWrap": true }
    ],
    "shippingAddress": { "line1": "12 St James's Square", "city": "London", "postcode": "SW1Y 4LB" },
    "billingAddress": { "line1": "12 St James's Square", "city": "London", "postcode": "SW1Y 4LB" },
    "notes": null,
    "tags": ["priority", "gift"]
  },
  {
    "id": "0b5e4f7a-1c2d-4e3f-8a9b-7c6d5e4f3a21",
    "orderNumber": 1002,
    "status": "pending",
    "placedAt": "2024-03-16T09:05:12+01:00",
    "customer": {
      "name": "Alan Turing",
      "email": "alan@example.org"
    },
    "items": [{ "sku": "DL-07", "title": "Desk lamp", "quantity": 1, "unitPrice": 24.99 }],
    "shippingAddress": { "line1": "1 Bletchley Park", "city": "Milton Keynes", "postcode": "MK3 6EB" },
    "notes": "Leave at the door",
    "tags": []
  },
  {
    "id": "c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f",
    "orderNumber": 1003,
    "status": "shipped",
    "placedAt": "2024-03-18T17:45:00Z",
    "customer": { "name": "Grace Hopper", "email": "grace@example.net" },
    "items": [],
    "shippingAddress": { "line1": "2 Navy Yard", "city": "Arlington", "postcode": "22202" },
    "notes": null,
    "tags": ["gift"]
  }
]`;
