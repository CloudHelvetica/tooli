/**
 * Reads an OpenAPI 3.x or Swagger 2.0 description into a flat list of operations, describes
 * its schemas in words, makes example values from them and builds example requests. Pure.
 */
import { parse as parseYaml } from 'yaml';
import type { CurlRequest } from '../curl-convert/logic';

type Json = Record<string, any>;

export const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;
export type Method = (typeof METHODS)[number];

export interface Param {
	name: string;
	in: 'path' | 'query' | 'header' | 'cookie';
	required: boolean;
	type: string;
	description: string;
	example: unknown;
}

export interface Body {
	contentType: string;
	/** Other content types the operation also accepts. */
	alternatives: string[];
	required: boolean;
	description: string;
	schema: Json | undefined;
	example: unknown;
}

export interface ResponseInfo {
	status: string;
	description: string;
	contentType: string;
	schema: Json | undefined;
	example: unknown;
}

export interface SecurityScheme {
	name: string;
	/** In words: "Bearer token", "API key in header X-API-Key"… */
	text: string;
	raw: Json;
}

export interface Operation {
	/** Unique within the API: "get /pets/{id}". */
	key: string;
	method: Method;
	path: string;
	summary: string;
	description: string;
	operationId: string;
	tags: string[];
	deprecated: boolean;
	params: Param[];
	body: Body | undefined;
	responses: ResponseInfo[];
	/** The schemes that satisfy the first security requirement; empty when no login is needed. */
	security: SecurityScheme[];
}

export interface Api {
	title: string;
	version: string;
	/** "OpenAPI 3.1.0" or "Swagger 2.0". */
	format: string;
	description: string;
	servers: string[];
	operations: Operation[];
	schemas: { name: string; schema: Json }[];
	security: SecurityScheme[];
	warnings: string[];
	/** The whole document, for resolving references later. */
	doc: Json;
}

const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parse JSON or YAML text. Throws a message fit to show. */
export function parseSpec(text: string): Json {
	const trimmed = text.trim();
	if (!trimmed) throw new Error('Nothing to read yet.');
	let doc: unknown;
	try {
		doc = trimmed.startsWith('{') ? JSON.parse(trimmed) : parseYaml(trimmed);
	} catch (error) {
		throw new Error(
			`That isn’t valid ${trimmed.startsWith('{') ? 'JSON' : 'YAML'}: ${(error as Error).message.split('\n')[0]}`,
		);
	}
	if (!isObject(doc))
		throw new Error('That isn’t an OpenAPI description: it should be an object with “openapi” and “paths”.');
	if (typeof doc.openapi !== 'string' && doc.swagger === undefined) {
		throw new Error(
			'That file has no “openapi” or “swagger” version line, so it isn’t an OpenAPI description.',
		);
	}
	return doc;
}

/** Follow a local reference ("#/components/schemas/Pet"). Undefined when it points nowhere. */
export function lookup(doc: Json, ref: string): unknown {
	if (!ref.startsWith('#/')) return undefined;
	let node: unknown = doc;
	for (const part of ref.slice(2).split('/')) {
		const key = decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~');
		if (!isObject(node) && !Array.isArray(node)) return undefined;
		node = (node as Json)[key];
	}
	return node;
}

/** The object a node stands for, following $ref chains. */
export function resolve(doc: Json, node: unknown): Json | undefined {
	for (let hops = 0; hops < 20 && isObject(node); hops++) {
		if (typeof node.$ref !== 'string') return node;
		node = lookup(doc, node.$ref);
	}
	return undefined;
}

export const refName = (ref: string) => decodeURIComponent(ref.slice(ref.lastIndexOf('/') + 1));

// ---- Schemas in words ---------------------------------------------------------------------

/** A short description of a schema's type: "string (uuid)", "array of Pet", "Cat or Dog". */
export function typeText(doc: Json, schema: unknown, depth = 0): string {
	if (!isObject(schema)) return 'any';
	if (typeof schema.$ref === 'string') return refName(schema.$ref);
	if (depth > 3) return 'object';
	for (const [key, joiner] of [
		['oneOf', ' or '],
		['anyOf', ' or '],
		['allOf', ' and '],
	] as const) {
		if (Array.isArray(schema[key]) && schema[key].length) {
			return schema[key].map((part: unknown) => typeText(doc, part, depth + 1)).join(joiner);
		}
	}
	const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
	const nullable = schema.nullable === true || types.includes('null');
	let type =
		types.filter((t) => t !== 'null')[0] ?? (schema.properties ? 'object' : schema.items ? 'array' : 'any');
	if (type === 'array') type = `array of ${typeText(doc, schema.items, depth + 1)}`;
	else if (schema.const !== undefined) type = JSON.stringify(schema.const);
	else if (Array.isArray(schema.enum)) type = schema.enum.map((v: unknown) => JSON.stringify(v)).join(' | ');
	else if (schema.format) type = `${type} (${schema.format})`;
	return nullable ? `${type} or null` : type;
}

/** Limits and defaults worth showing next to a type: "1 to 100, default 20". */
export function constraintText(schema: Json): string {
	const parts: string[] = [];
	const range = (low: unknown, high: unknown, unit: string) => {
		if (low !== undefined && high !== undefined) parts.push(`${low} to ${high}${unit}`);
		else if (low !== undefined) parts.push(`at least ${low}${unit}`);
		else if (high !== undefined) parts.push(`at most ${high}${unit}`);
	};
	range(schema.minimum, schema.maximum, '');
	range(schema.minLength, schema.maxLength, ' characters');
	range(schema.minItems, schema.maxItems, ' items');
	if (schema.pattern) parts.push(`matches ${schema.pattern}`);
	if (schema.default !== undefined) parts.push(`default ${JSON.stringify(schema.default)}`);
	if (schema.readOnly) parts.push('read only');
	if (schema.writeOnly) parts.push('write only');
	if (schema.deprecated) parts.push('deprecated');
	return parts.join(', ');
}

/** allOf parts folded into one object schema, so its properties can be listed together. */
export function merged(doc: Json, schema: unknown): Json | undefined {
	const base = resolve(doc, schema);
	if (!base || !Array.isArray(base.allOf)) return base;
	const out: Json = { ...base, properties: { ...base.properties }, required: [...(base.required ?? [])] };
	delete out.allOf;
	for (const part of base.allOf) {
		const piece = merged(doc, part);
		if (!piece) continue;
		Object.assign(out.properties, piece.properties);
		out.required.push(...(piece.required ?? []));
		out.type ??= piece.type;
		out.description ??= piece.description;
	}
	return out;
}

export interface SchemaRow {
	/** Nesting level, 0 for the top properties. */
	depth: number;
	name: string;
	type: string;
	required: boolean;
	description: string;
}

/** A schema's properties as rows, nested objects and array items indented below their parent. */
export function schemaRows(doc: Json, schema: unknown, maxDepth = 5): SchemaRow[] {
	const rows: SchemaRow[] = [];
	const walk = (node: unknown, depth: number, seen: Json[]) => {
		let target = merged(doc, node);
		// An array's rows are those of its items.
		while (target && !target.properties && target.items) target = merged(doc, target.items);
		if (!target || !isObject(target.properties) || depth > maxDepth || seen.includes(target)) return;
		const required: string[] = Array.isArray(target.required) ? target.required : [];
		for (const [name, property] of Object.entries(target.properties)) {
			const detail = resolve(doc, property) ?? {};
			const extra = constraintText(detail);
			rows.push({
				depth,
				name,
				type: typeText(doc, property),
				required: required.includes(name),
				description: [String(detail.description ?? '').trim(), extra].filter(Boolean).join(' · '),
			});
			walk(property, depth + 1, [...seen, target]);
		}
	};
	walk(schema, 0, []);
	return rows;
}

// ---- Example values -----------------------------------------------------------------------

const FORMAT_EXAMPLES: Record<string, string> = {
	'date-time': '2026-01-15T09:30:00Z',
	date: '2026-01-15',
	time: '09:30:00',
	email: 'user@example.com',
	uuid: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
	uri: 'https://example.com',
	url: 'https://example.com',
	hostname: 'example.com',
	ipv4: '192.0.2.1',
	ipv6: '2001:db8::1',
	byte: 'aGVsbG8=',
	binary: '<binary>',
	password: '********',
};

/** An example value for a schema, from its own examples where it has them. */
export function exampleOf(doc: Json, schema: unknown, seen: Json[] = []): unknown {
	const target = resolve(doc, schema);
	if (!target) return null;
	if (target.example !== undefined) return target.example;
	if (Array.isArray(target.examples) && target.examples.length) return target.examples[0];
	if (target.const !== undefined) return target.const;
	if (target.default !== undefined) return target.default;
	if (Array.isArray(target.enum) && target.enum.length) return target.enum[0];
	if (seen.includes(target) || seen.length > 8) return target.type === 'array' ? [] : {};
	const next = [...seen, target];
	if (Array.isArray(target.allOf)) return exampleOf(doc, merged(doc, target), next);
	const choice = target.oneOf ?? target.anyOf;
	if (Array.isArray(choice) && choice.length) return exampleOf(doc, choice[0], next);
	const type = Array.isArray(target.type) ? target.type.find((t: string) => t !== 'null') : target.type;
	if (type === 'object' || isObject(target.properties)) {
		const out: Json = {};
		for (const [name, property] of Object.entries(target.properties ?? {})) {
			out[name] = exampleOf(doc, property, next);
		}
		if (!Object.keys(out).length && isObject(target.additionalProperties)) {
			out.key = exampleOf(doc, target.additionalProperties, next);
		}
		return out;
	}
	if (type === 'array' || target.items) return [exampleOf(doc, target.items, next)];
	if (type === 'integer') return target.minimum ?? 0;
	if (type === 'number') return target.minimum ?? 0;
	if (type === 'boolean') return true;
	if (type === 'string') return FORMAT_EXAMPLES[target.format] ?? 'string';
	return null;
}

// ---- Reading the description --------------------------------------------------------------

function schemeText(scheme: Json): string {
	if (scheme.type === 'http') {
		if (/^bearer$/i.test(scheme.scheme))
			return `Bearer token${scheme.bearerFormat ? ` (${scheme.bearerFormat})` : ''}`;
		if (/^basic$/i.test(scheme.scheme)) return 'Basic login (user name and password)';
		return `HTTP ${scheme.scheme} authentication`;
	}
	if (scheme.type === 'basic') return 'Basic login (user name and password)';
	if (scheme.type === 'apiKey') return `API key in ${scheme.in} “${scheme.name}”`;
	if (scheme.type === 'oauth2') return 'OAuth 2.0 access token';
	if (scheme.type === 'openIdConnect') return 'OpenID Connect token';
	if (scheme.type === 'mutualTLS') return 'Client certificate (mutual TLS)';
	return String(scheme.type ?? 'Unknown scheme');
}

/** Prefer JSON, then anything else in the order written. */
function pickContent(content: unknown): [string, Json] | undefined {
	if (!isObject(content)) return undefined;
	const entries = Object.entries(content).filter(([, value]) => isObject(value)) as [string, Json][];
	return entries.find(([type]) => /json/i.test(type)) ?? entries[0];
}

function mediaExample(doc: Json, media: Json): unknown {
	if (media.example !== undefined) return media.example;
	if (isObject(media.examples)) {
		const first = resolve(doc, Object.values(media.examples)[0]);
		if (first?.value !== undefined) return first.value;
	}
	return media.schema ? exampleOf(doc, media.schema) : undefined;
}

function swaggerServers(doc: Json): string[] {
	if (!doc.host) return doc.basePath ? [String(doc.basePath)] : [];
	const schemes: string[] = Array.isArray(doc.schemes) && doc.schemes.length ? doc.schemes : ['https'];
	return schemes.map((scheme) => `${scheme}://${doc.host}${doc.basePath ?? ''}`.replace(/\/$/, ''));
}

/** A server address with its {variables} filled in with their defaults. */
function serverUrl(server: Json): string {
	return String(server.url ?? '')
		.replace(/\{([^}]+)\}/g, (whole, name: string) => String(server.variables?.[name]?.default ?? whole))
		.replace(/\/$/, '');
}

export function readApi(doc: Json): Api {
	const swagger = doc.swagger !== undefined;
	const warnings: string[] = [];
	const rawSchemes: Json = (swagger ? doc.securityDefinitions : doc.components?.securitySchemes) ?? {};
	const schemes = new Map<string, SecurityScheme>();
	for (const [name, value] of Object.entries(rawSchemes)) {
		const raw = resolve(doc, value);
		if (raw) schemes.set(name, { name, text: schemeText(raw), raw });
	}
	const securityFor = (requirement: unknown): SecurityScheme[] => {
		const first = Array.isArray(requirement) ? requirement[0] : undefined;
		if (!isObject(first)) return [];
		return Object.keys(first).flatMap((name) => schemes.get(name) ?? []);
	};

	const operations: Operation[] = [];
	const external = new Set<string>();
	for (const [path, rawItem] of Object.entries(isObject(doc.paths) ? doc.paths : {})) {
		const item = resolve(doc, rawItem);
		if (!item) continue;
		for (const method of METHODS) {
			const op = item[method];
			if (!isObject(op)) continue;

			const params = new Map<string, Param>();
			let body: Body | undefined;
			const formFields: Json = {};
			for (const raw of [
				...(Array.isArray(item.parameters) ? item.parameters : []),
				...(Array.isArray(op.parameters) ? op.parameters : []),
			]) {
				if (isObject(raw) && typeof raw.$ref === 'string' && !raw.$ref.startsWith('#'))
					external.add(raw.$ref);
				const param = resolve(doc, raw);
				if (!param?.name) continue;
				if (param.in === 'body') {
					const type = op.consumes?.[0] ?? doc.consumes?.[0] ?? 'application/json';
					body = {
						contentType: type,
						alternatives: [],
						required: param.required === true,
						description: String(param.description ?? ''),
						schema: param.schema,
						example: exampleOf(doc, param.schema),
					};
					continue;
				}
				if (param.in === 'formData') {
					formFields[param.name] = param;
					continue;
				}
				const schema = param.schema ?? param;
				params.set(`${param.in}:${param.name}`, {
					name: String(param.name),
					in: param.in,
					required: param.required === true || param.in === 'path',
					type: [typeText(doc, schema), constraintText(resolve(doc, schema) ?? {})]
						.filter(Boolean)
						.join(', '),
					description: String(param.description ?? ''),
					example: param.example ?? exampleOf(doc, schema),
				});
			}
			if (Object.keys(formFields).length) {
				const schema = { type: 'object', properties: formFields };
				const hasFile = Object.values(formFields).some((field: any) => field.type === 'file');
				body = {
					contentType: hasFile
						? 'multipart/form-data'
						: (op.consumes?.[0] ?? 'application/x-www-form-urlencoded'),
					alternatives: [],
					required: true,
					description: '',
					schema,
					example: exampleOf(doc, schema),
				};
			}
			const requestBody = resolve(doc, op.requestBody);
			const media = pickContent(requestBody?.content);
			if (requestBody && media) {
				body = {
					contentType: media[0],
					alternatives: Object.keys(requestBody.content).filter((type) => type !== media[0]),
					required: requestBody.required === true,
					description: String(requestBody.description ?? ''),
					schema: media[1].schema,
					example: mediaExample(doc, media[1]),
				};
			}

			const responses: ResponseInfo[] = [];
			for (const [status, rawResponse] of Object.entries(isObject(op.responses) ? op.responses : {})) {
				const response = resolve(doc, rawResponse);
				if (!response) continue;
				const content = swagger
					? response.schema
						? {
								[op.produces?.[0] ?? doc.produces?.[0] ?? 'application/json']: {
									schema: response.schema,
									example: Object.values(response.examples ?? {})[0],
								},
							}
						: undefined
					: response.content;
				const picked = pickContent(content);
				responses.push({
					status,
					description: String(response.description ?? ''),
					contentType: picked?.[0] ?? '',
					schema: picked?.[1].schema,
					example: picked ? mediaExample(doc, picked[1]) : undefined,
				});
			}

			operations.push({
				key: `${method} ${path}`,
				method,
				path,
				summary: String(op.summary ?? ''),
				description: String(op.description ?? ''),
				operationId: String(op.operationId ?? ''),
				tags: Array.isArray(op.tags) && op.tags.length ? op.tags.map(String) : ['Other'],
				deprecated: op.deprecated === true,
				params: [...params.values()],
				body,
				responses,
				security: securityFor(op.security ?? doc.security),
			});
		}
	}

	JSON.stringify(doc, (key, value) => {
		if (key === '$ref' && typeof value === 'string' && !value.startsWith('#')) external.add(value);
		return value;
	});
	if (external.size) {
		warnings.push(
			`This description points to ${external.size === 1 ? 'another file' : `${external.size} other files`} (${[
				...external,
			]
				.slice(0, 3)
				.map((ref) => ref.split('#')[0])
				.join(
					', ',
				)}${external.size > 3 ? '…' : ''}). Those parts can’t be shown; bundle it into one file to see everything.`,
		);
	}
	if (!operations.length) warnings.push('No operations found under “paths”.');

	const servers = swagger
		? swaggerServers(doc)
		: (Array.isArray(doc.servers) ? doc.servers : []).filter(isObject).map(serverUrl).filter(Boolean);
	const schemaMap: Json = (swagger ? doc.definitions : doc.components?.schemas) ?? {};
	return {
		title: String(doc.info?.title ?? 'Untitled API'),
		version: String(doc.info?.version ?? ''),
		format: swagger ? `Swagger ${doc.swagger}` : `OpenAPI ${doc.openapi}`,
		description: String(doc.info?.description ?? ''),
		servers,
		operations,
		schemas: Object.entries(schemaMap)
			.filter(([, schema]) => isObject(schema))
			.map(([name, schema]) => ({ name, schema: schema as Json })),
		security: [...schemes.values()],
		warnings,
		doc,
	};
}

/** Operations grouped by their first tag, in the order tags are declared, then first seen. */
export function groupByTag(
	api: Api,
	operations: readonly Operation[],
): { tag: string; description: string; operations: Operation[] }[] {
	const declared: Json[] = Array.isArray(api.doc.tags) ? api.doc.tags.filter(isObject) : [];
	const groups = new Map<string, Operation[]>(declared.map((tag) => [String(tag.name), []]));
	for (const operation of operations) {
		const tag = operation.tags[0]!;
		if (!groups.has(tag)) groups.set(tag, []);
		groups.get(tag)!.push(operation);
	}
	return [...groups]
		.filter(([, list]) => list.length)
		.map(([tag, list]) => ({
			tag,
			description: String(declared.find((t) => t.name === tag)?.description ?? ''),
			operations: list,
		}));
}

/** Operations whose path, summary, id or tags contain every word typed. */
export function filterOperations(operations: readonly Operation[], query: string): Operation[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [...operations];
	return operations.filter((op) => {
		const haystack =
			`${op.method} ${op.path} ${op.summary} ${op.operationId} ${op.tags.join(' ')}`.toLowerCase();
		return words.every((word) => haystack.includes(word));
	});
}

// ---- Example requests ---------------------------------------------------------------------

const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

/**
 * An example request for an operation: required parameters (and optional ones that come with
 * an example of their own) filled in, the example body, and placeholders for credentials.
 */
export function buildRequest(api: Api, operation: Operation, server: string): CurlRequest {
	const request: CurlRequest = {
		method: operation.method.toUpperCase(),
		url: '',
		headers: [],
		body: null,
		form: [],
		auth: null,
		insecure: false,
		followRedirects: false,
		notes: [],
	};
	const query: [string, string][] = [];
	const cookies: string[] = [];
	let path = operation.path;
	for (const param of operation.params) {
		const value = Array.isArray(param.example)
			? param.example.map(asText).join(',')
			: asText(param.example ?? '');
		if (param.in === 'path') path = path.replace(`{${param.name}}`, encodeURIComponent(value || param.name));
		else if (!param.required) continue;
		else if (param.in === 'query') query.push([param.name, value]);
		else if (param.in === 'header') request.headers.push([param.name, value]);
		else if (param.in === 'cookie') cookies.push(`${param.name}=${value}`);
	}

	for (const scheme of operation.security) {
		const raw = scheme.raw;
		if (raw.type === 'apiKey') {
			if (raw.in === 'query') query.push([raw.name, 'YOUR_API_KEY']);
			else if (raw.in === 'cookie') cookies.push(`${raw.name}=YOUR_API_KEY`);
			else request.headers.push([raw.name, 'YOUR_API_KEY']);
		} else if (raw.type === 'basic' || (raw.type === 'http' && /^basic$/i.test(raw.scheme))) {
			request.auth = { user: 'USER', password: 'PASSWORD' };
		} else if (raw.type === 'http' || raw.type === 'oauth2' || raw.type === 'openIdConnect') {
			request.headers.push(['Authorization', 'Bearer YOUR_TOKEN']);
		}
	}
	if (cookies.length) request.headers.push(['Cookie', cookies.join('; ')]);

	const body = operation.body;
	if (body) {
		const example = body.example;
		if (/multipart\/form-data/i.test(body.contentType) && isObject(example)) {
			const properties = merged(api.doc, body.schema)?.properties ?? {};
			for (const [name, value] of Object.entries(example)) {
				const field = resolve(api.doc, properties[name]);
				const file = field?.format === 'binary' || field?.type === 'file';
				request.form.push([name, file ? '@file' : asText(value)]);
			}
		} else if (/x-www-form-urlencoded/i.test(body.contentType) && isObject(example)) {
			request.headers.push(['Content-Type', body.contentType]);
			request.body = new URLSearchParams(Object.entries(example).map(([k, v]) => [k, asText(v)])).toString();
		} else {
			request.headers.push(['Content-Type', body.contentType]);
			request.body = /json/i.test(body.contentType)
				? JSON.stringify(example ?? {}, null, 2)
				: asText(example ?? '');
		}
	}
	const accept = operation.responses.find((response) => response.contentType)?.contentType;
	if (accept) request.headers.unshift(['Accept', accept]);

	const search = query
		.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
		.join('&');
	request.url = `${server.replace(/\/$/, '')}${path}${search ? `?${search}` : ''}`;
	return request;
}

/** Quote a word for a POSIX shell, only when it needs it. */
export function shellQuote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

export function toCurl(request: CurlRequest): string {
	const lines = [`curl${request.method === 'GET' ? '' : ` -X ${request.method}`} ${shellQuote(request.url)}`];
	if (request.auth) lines.push(`-u ${shellQuote(`${request.auth.user}:${request.auth.password}`)}`);
	for (const [name, value] of request.headers) lines.push(`-H ${shellQuote(`${name}: ${value}`)}`);
	for (const [name, value] of request.form) lines.push(`-F ${shellQuote(`${name}=${value}`)}`);
	if (request.body !== null) lines.push(`-d ${shellQuote(request.body)}`);
	return lines.join(' \\\n  ');
}

/** "2xx" kinds for colouring a response status. */
export function statusKind(status: string): 'ok' | 'redirect' | 'client' | 'server' | 'other' {
	return ({ 2: 'ok', 3: 'redirect', 4: 'client', 5: 'server' } as const)[Number(status[0])] ?? 'other';
}
