import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCurl } from '../curl-convert/logic';
import {
	buildRequest,
	exampleOf,
	filterOperations,
	groupByTag,
	parseSpec,
	readApi,
	schemaRows,
	shellQuote,
	toCurl,
	typeText,
} from './logic';

const sample = readFileSync(new URL('../../../public/samples/sample-openapi.yaml', import.meta.url), 'utf8');
const api = readApi(parseSpec(sample));
const op = (key: string) => api.operations.find((o) => o.key === key)!;

describe('parseSpec', () => {
	it('reads JSON and YAML', () => {
		expect(parseSpec('{"openapi":"3.0.0","paths":{}}').openapi).toBe('3.0.0');
		expect(parseSpec('swagger: "2.0"\npaths: {}').swagger).toBe('2.0');
	});
	it('explains what is wrong', () => {
		expect(() => parseSpec('')).toThrow(/Nothing/);
		expect(() => parseSpec('{"a":')).toThrow(/valid JSON/);
		expect(() => parseSpec('name: test')).toThrow(/openapi/);
		expect(() => parseSpec('- a\n- b')).toThrow(/OpenAPI/);
	});
});

describe('readApi', () => {
	it('reads the header, servers and security', () => {
		expect(api.title).toBe('Harbour Books API');
		expect(api.format).toBe('OpenAPI 3.1.0');
		expect(api.servers).toEqual([
			'https://api.harbourbooks.example/v1',
			'https://eu.sandbox.harbourbooks.example/v1',
		]);
		expect(api.security.map((s) => s.text)).toEqual(['API key in header “X-API-Key”', 'Bearer token (JWT)']);
		expect(api.warnings).toEqual([]);
	});
	it('lists operations with parameters from the path and from references', () => {
		expect(api.operations.map((o) => o.key)).toEqual([
			'get /books',
			'post /books',
			'get /books/{bookId}',
			'delete /books/{bookId}',
			'put /books/{bookId}/cover',
			'post /orders',
			'get /orders/{orderId}',
		]);
		expect(op('get /books').params.map((p) => `${p.in}:${p.name}:${p.type}`)).toEqual([
			'query:q:string',
			'query:genre:Genre',
			'query:limit:integer, 1 to 100, default 20',
			'query:cursor:string',
		]);
		expect(op('get /books/{bookId}').params[0]).toMatchObject({
			name: 'bookId',
			in: 'path',
			required: true,
			example: 'bk_3fZ9',
		});
		expect(op('delete /books/{bookId}').deprecated).toBe(true);
	});
	it('resolves security per operation', () => {
		expect(op('get /books').security).toEqual([]);
		expect(op('post /books').security.map((s) => s.name)).toEqual(['staffLogin']);
		expect(op('post /orders').security.map((s) => s.name)).toEqual(['apiKey']);
	});
	it('reads responses, including referenced ones with their examples', () => {
		const responses = op('get /books/{bookId}').responses;
		expect(responses.map((r) => r.status)).toEqual(['200', '404']);
		expect(responses[1]!.example).toEqual({ code: 'not_found', message: 'No book with id bk_0000.' });
		expect(op('get /books').responses[1]).toMatchObject({ status: '429', contentType: '' });
	});
	it('reads Swagger 2.0', () => {
		const old = readApi(
			parseSpec(
				JSON.stringify({
					swagger: '2.0',
					info: { title: 'Old', version: '1' },
					host: 'api.example.com',
					basePath: '/v2',
					schemes: ['https', 'http'],
					securityDefinitions: { basic: { type: 'basic' } },
					security: [{ basic: [] }],
					paths: {
						'/pets': {
							post: {
								consumes: ['application/json'],
								parameters: [
									{ in: 'body', name: 'pet', required: true, schema: { $ref: '#/definitions/Pet' } },
								],
								responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Pet' } } },
							},
						},
						'/upload': {
							post: {
								parameters: [
									{ in: 'formData', name: 'file', type: 'file' },
									{ in: 'formData', name: 'note', type: 'string' },
								],
								responses: { 204: { description: 'done' } },
							},
						},
					},
					definitions: { Pet: { type: 'object', properties: { name: { type: 'string', example: 'Rex' } } } },
				}),
			),
		);
		expect(old.format).toBe('Swagger 2.0');
		expect(old.servers).toEqual(['https://api.example.com/v2', 'http://api.example.com/v2']);
		expect(old.operations[0]!.body).toMatchObject({
			contentType: 'application/json',
			example: { name: 'Rex' },
		});
		expect(old.operations[0]!.responses[0]).toMatchObject({
			contentType: 'application/json',
			example: { name: 'Rex' },
		});
		expect(old.operations[1]!.body!.contentType).toBe('multipart/form-data');
		expect(toCurl(buildRequest(old, old.operations[0]!, old.servers[0]!))).toContain('-u USER:PASSWORD');
		expect(old.schemas.map((s) => s.name)).toEqual(['Pet']);
	});
	it('warns about references to other files', () => {
		const split = readApi(
			parseSpec(
				'openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        "200":\n          $ref: "./responses.yaml#/Ok"',
			),
		);
		expect(split.warnings[0]).toMatch(/another file \(\.\/responses\.yaml\)/);
	});
});

describe('schemas', () => {
	const schema = (name: string) => api.schemas.find((s) => s.name === name)!.schema;
	it('describes types in words', () => {
		expect(typeText(api.doc, { type: 'array', items: { $ref: '#/components/schemas/Book' } })).toBe(
			'array of Book',
		);
		expect(typeText(api.doc, { type: ['string', 'null'] })).toBe('string or null');
		expect(typeText(api.doc, schema('Genre'))).toBe(
			'"fiction" | "crime" | "travel" | "cooking" | "children"',
		);
		expect(typeText(api.doc, { oneOf: [{ type: 'string' }, { type: 'integer', format: 'int64' }] })).toBe(
			'string or integer (int64)',
		);
		expect(typeText(api.doc, schema('Book'))).toBe('NewBook and object');
	});
	it('lists properties, merging allOf and nesting', () => {
		const rows = schemaRows(api.doc, schema('Book'));
		expect(rows.filter((r) => r.depth === 0).map((r) => `${r.name}${r.required ? '*' : ''}`)).toEqual([
			'title*',
			'author*',
			'genre',
			'price*',
			'published',
			'id*',
			'available*',
			'related',
		]);
		expect(rows.find((r) => r.name === 'amount')).toMatchObject({
			depth: 1,
			type: 'integer',
			required: true,
		});
		expect(rows.find((r) => r.name === 'id')!.description).toBe('read only');
	});
	it('makes examples, stopping at schemas that contain themselves', () => {
		expect(exampleOf(api.doc, schema('NewOrder'))).toEqual({
			email: 'user@example.com',
			lines: [{ bookId: 'bk_3fZ9', quantity: 1 }],
			giftNote: 'string',
		});
		const book = exampleOf(api.doc, schema('Book')) as any;
		expect(book.price).toEqual({ amount: 1299, currency: 'GBP' });
		expect(book.genre).toBe('fiction');
		expect(JSON.stringify(book).length).toBeLessThan(2000);
	});
});

describe('grouping and filtering', () => {
	it('groups by tag in declared order', () => {
		expect(groupByTag(api, api.operations).map((g) => `${g.tag}:${g.operations.length}`)).toEqual([
			'Catalogue:5',
			'Orders:2',
		]);
	});
	it('filters by every word', () => {
		expect(filterOperations(api.operations, 'post order').map((o) => o.key)).toEqual(['post /orders']);
		expect(filterOperations(api.operations, 'cover')).toHaveLength(1);
		expect(filterOperations(api.operations, '  ')).toHaveLength(7);
	});
});

describe('example requests', () => {
	const server = api.servers[0]!;
	it('fills in the path, required parameters and the API key', () => {
		expect(toCurl(buildRequest(api, op('get /orders/{orderId}'), server))).toBe(
			"curl https://api.harbourbooks.example/v1/orders/ord_8Qk2 \\\n  -H 'Accept: application/json' \\\n  -H 'X-API-Key: YOUR_API_KEY'",
		);
		expect(buildRequest(api, op('get /books'), server).url).toBe('https://api.harbourbooks.example/v1/books');
	});
	it('writes a JSON body that survives the shell', () => {
		const curl = toCurl(buildRequest(api, op('post /books'), server));
		expect(curl).toContain('-X POST');
		expect(curl).toContain("-H 'Authorization: Bearer YOUR_TOKEN'");
		const back = parseCurl(curl);
		expect(back.method).toBe('POST');
		expect(JSON.parse(back.body!).title).toBe("The Lighthouse Keeper's Year");
	});
	it('sends required headers and form uploads', () => {
		expect(toCurl(buildRequest(api, op('post /orders'), server))).toContain(
			"-H 'Idempotency-Key: 3fa85f64-5717-4562-b3fc-2c963f66afa6'",
		);
		const upload = toCurl(buildRequest(api, op('put /books/{bookId}/cover'), server));
		expect(upload).toContain('-F image=@file');
		expect(upload).toContain("-F 'caption=Front cover'");
		expect(upload).not.toContain('Content-Type');
	});
	it('quotes only when needed', () => {
		expect(shellQuote('abc-1.2/x')).toBe('abc-1.2/x');
		expect(shellQuote("it's")).toBe(`'it'\\''s'`);
		expect(shellQuote('')).toBe("''");
	});
});
