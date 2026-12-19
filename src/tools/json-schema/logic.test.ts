import { describe, expect, it } from 'vitest';
import {
	commonSuffix,
	detectFormat,
	inferFromSamples,
	inferFromText,
	parseSamples,
	pascalCase,
	SAMPLE,
	singular,
	type InferOptions,
	type JsonValue,
} from './logic';

const schemaOf = (samples: JsonValue[], options: InferOptions = {}) =>
	JSON.parse(inferFromSamples(samples, options).schema) as Record<string, unknown>;
const typesOf = (samples: JsonValue[], options: InferOptions = {}) =>
	inferFromSamples(samples, options).typescript;
const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

describe('JSON Schema', () => {
	it('describes a single object with every property required', () => {
		expect(schemaOf([{ id: 1, name: 'Ada', score: 9.5, admin: false, tags: ['a'] }])).toEqual({
			$schema: DRAFT,
			title: 'Root',
			type: 'object',
			properties: {
				id: { type: 'integer' },
				name: { type: 'string' },
				score: { type: 'number' },
				admin: { type: 'boolean' },
				tags: { type: 'array', items: { type: 'string' } },
			},
			required: ['id', 'name', 'score', 'admin', 'tags'],
		});
	});

	it('merges array items: optional, nullable and widened types', () => {
		const schema = schemaOf(
			[
				[
					{ a: 1, b: 'x', c: null },
					{ a: 2.5, c: 'y', d: true },
				],
			],
			{ inline: true },
		);
		expect(schema.items).toEqual({
			type: 'object',
			properties: {
				a: { type: 'number' },
				b: { type: 'string' },
				c: { type: ['string', 'null'] },
				d: { type: 'boolean' },
			},
			required: ['a', 'c'],
		});
	});

	it('merges several samples at the root', () => {
		const schema = schemaOf([{ a: 1, b: 2 }, { a: 3 }, { a: 4, c: 'x' }]);
		expect(schema.required).toEqual(['a']);
		expect(Object.keys(schema.properties as object)).toEqual(['a', 'b', 'c']);
	});

	it('keeps integers apart from numbers until a fraction shows up', () => {
		expect(schemaOf([[1, 2, -3, 1e3]]).items).toEqual({ type: 'integer' });
		expect(schemaOf([[1, 2.5]]).items).toEqual({ type: 'number' });
		expect(schemaOf([{ n: 1 }, { n: 0.5 }]).properties).toEqual({ n: { type: 'number' } });
	});

	it('lists every type for unions, with type-specific keywords side by side', () => {
		const schema = schemaOf([[1, 'a', null, true, { a: 1 }, [1]]], { inline: true });
		expect(schema.items).toEqual({
			type: ['object', 'array', 'string', 'integer', 'boolean', 'null'],
			properties: { a: { type: 'integer' } },
			required: ['a'],
			items: { type: 'integer' },
		});
	});

	it('handles empty arrays and objects', () => {
		expect(schemaOf([[]])).toEqual({ $schema: DRAFT, title: 'Root', type: 'array' });
		expect(schemaOf([{}])).toEqual({ $schema: DRAFT, title: 'Root', type: 'object' });
		// Items come from the arrays that have some.
		expect(schemaOf([{ a: [] }, { a: ['x'] }]).properties).toEqual({
			a: { type: 'array', items: { type: 'string' } },
		});
		expect(schemaOf([null])).toEqual({ $schema: DRAFT, title: 'Root', type: 'null' });
	});

	it('names nested objects in $defs, sharing one definition for one structure', () => {
		const schema = schemaOf([
			{
				customer: { name: 'Ada' },
				shippingAddress: { city: 'London' },
				billingAddress: { city: 'Paris' },
				lines: [{ sku: 'A' }],
			},
		]);
		expect(schema.properties).toEqual({
			customer: { $ref: '#/$defs/Customer' },
			shippingAddress: { $ref: '#/$defs/Address' },
			billingAddress: { $ref: '#/$defs/Address' },
			lines: { type: 'array', items: { $ref: '#/$defs/Line' } },
		});
		expect(Object.keys(schema.$defs as object)).toEqual(['Customer', 'Address', 'Line']);
	});

	it('uses anyOf when a named object can also be something else', () => {
		const schema = schemaOf([{ meta: { v: 1 } }, { meta: null }]);
		expect(schema.properties).toEqual({ meta: { anyOf: [{ $ref: '#/$defs/Meta' }, { type: 'null' }] } });
		const root = schemaOf([{ a: 1 }, 'text']);
		expect(root.anyOf).toEqual([{ $ref: '#/$defs/RootObject' }, { type: 'string' }]);
		expect(root.$defs).toEqual({
			RootObject: { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'] },
		});
	});

	it('keeps awkward property names as they are', () => {
		const schema = schemaOf([
			JSON.parse('{"__proto__": {"x": 1}, "a b": 1, "": 2, "constructor": 3}') as JsonValue,
		]);
		expect(Object.keys(schema.properties as object)).toEqual(['__proto__', 'a b', '', 'constructor']);
		expect((schema.$defs as Record<string, unknown>).Proto).toBeDefined();
	});
});

describe('string formats', () => {
	it('detects formats only when the value really matches', () => {
		const cases: [string, string | undefined][] = [
			['2024-03-15T14:30:00Z', 'date-time'],
			['2024-03-15t14:30:00.123+01:00', 'date-time'],
			['2024-02-29T23:59:60-05:30', 'date-time'],
			['2023-02-29T10:00:00Z', undefined],
			['2024-03-15T14:30:00', undefined],
			['2024-03-15 14:30:00Z', undefined],
			['2024-13-01T00:00:00Z', undefined],
			['2024-03-15T24:00:00Z', undefined],
			['2024-03-15', 'date'],
			['2024-04-31', undefined],
			['2000-02-29', 'date'],
			['1900-02-29', undefined],
			['15/03/2024', undefined],
			['ada@example.com', 'email'],
			['first.last+tag@sub.example.co.uk', 'email'],
			['ada@localhost', undefined],
			['ada example@x.com', undefined],
			['https://example.com/a?b=c#d', 'uri'],
			['ftp://files.example.org', 'uri'],
			['mailto:ada@example.com', 'uri'],
			['urn:isbn:0451450523', 'uri'],
			['12:30', undefined],
			['key:value', undefined],
			['/relative/path', undefined],
			['https://', undefined],
			['6f1c2a9e-8d3b-4c55-9a1e-2f7b8c9d0e11', 'uuid'],
			['6F1C2A9E-8D3B-4C55-9A1E-2F7B8C9D0E11', 'uuid'],
			['6f1c2a9e8d3b4c559a1e2f7b8c9d0e11', undefined],
			['192.168.0.1', 'ipv4'],
			['256.1.1.1', undefined],
			['01.2.3.4', undefined],
			['', undefined],
			['hello', undefined],
		];
		for (const [value, format] of cases) expect(detectFormat(value), value).toBe(format);
	});

	it('keeps a format only when every string at that position has it', () => {
		expect(schemaOf([['2024-01-01', '2024-02-02']]).items).toEqual({ type: 'string', format: 'date' });
		expect(schemaOf([['2024-01-01', '2024-02-02T10:00:00Z']]).items).toEqual({ type: 'string' });
		expect(schemaOf([['2024-01-01', '']]).items).toEqual({ type: 'string' });
		expect(schemaOf([['2024-01-01', null]]).items).toEqual({ type: ['string', 'null'], format: 'date' });
		expect(schemaOf([['2024-01-01']], { formats: false }).items).toEqual({ type: 'string' });
	});
});

describe('enums', () => {
	const statuses = [{ s: 'open' }, { s: 'closed' }, { s: 'open' }, { s: 'open' }];

	it('are off unless asked for', () => {
		expect(schemaOf([statuses], { inline: true }).items).toMatchObject({
			properties: { s: { type: 'string' } },
		});
	});

	it('turn small repeated sets into enums and literal unions', () => {
		expect(schemaOf([statuses], { enums: true, inline: true }).items).toMatchObject({
			properties: { s: { type: 'string', enum: ['open', 'closed'] } },
		});
		expect(typesOf([statuses], { enums: true })).toContain('s: "open" | "closed";');
	});

	it('need repeats, few values, short strings and nothing but strings', () => {
		const enumOf = (values: JsonValue[]) =>
			(schemaOf([values], { enums: true }).items as { enum?: JsonValue[] }).enum;
		expect(enumOf(['a', 'b', 'c'])).toBeUndefined(); // no repeats
		expect(enumOf(['a', 'a'])).toBeUndefined(); // one value twice
		expect(enumOf(['a', 'a', 'a'])).toEqual(['a']);
		expect(enumOf(['a', 'b', 'a', null])).toEqual(['a', 'b', null]);
		expect(enumOf(['a', 'b', 'a', 1])).toBeUndefined();
		expect(enumOf([...'abcdefghijk', ...'abcdefghijk'])).toBeUndefined(); // eleven values
		expect(enumOf(['x'.repeat(41), 'x'.repeat(41)])).toBeUndefined();
		expect(enumOf(['2024-01-01', '2024-01-01', '2024-01-01'])).toBeUndefined(); // has a format
	});
});

describe('TypeScript', () => {
	it('writes interfaces for nested objects with sensible names', () => {
		expect(inferFromText(SAMPLE).typescript).toBe(`export type Root = RootItem[];

export interface RootItem {
  id: string;
  orderNumber: number;
  status: string;
  placedAt: string;
  customer: Customer;
  items: Item[];
  shippingAddress: Address;
  billingAddress?: Address;
  notes: string | null;
  tags: string[];
}

export interface Customer {
  name: string;
  email: string;
  website?: string;
}

export interface Item {
  sku: string;
  title: string;
  quantity: number;
  unitPrice: number;
  giftWrap?: boolean;
}

export interface Address {
  line1: string;
  city: string;
  postcode: string;
}
`);
	});

	it('offers type aliases, readonly members and inline nested types', () => {
		const sample = [{ user: { name: 'Ada', roles: ['admin'] }, points: [{ x: 1, y: 2 }] }];
		expect(typesOf(sample, { declaration: 'type', readonly: true, rootName: 'payload' }))
			.toBe(`export type Payload = {
  readonly user: User;
  readonly points: readonly Point[];
};

export type User = {
  readonly name: string;
  readonly roles: readonly string[];
};

export type Point = {
  readonly x: number;
  readonly y: number;
};
`);
		expect(typesOf(sample, { inline: true })).toBe(`export interface Root {
  user: {
    name: string;
    roles: string[];
  };
  points: {
    x: number;
    y: number;
  }[];
}
`);
		expect(JSON.parse(inferFromSamples(sample, { inline: true }).schema).$defs).toBeUndefined();
		expect(typesOf([[[['a']], [[1]]]], { readonly: true })).toBe(
			'export type Root = readonly (readonly (readonly (string | number)[])[])[];\n',
		);
	});

	it('brackets unions inside arrays and quotes awkward names', () => {
		expect(typesOf([{ 'first-name': 'a', '2fa': true, ok: [1, 'x', null], éclair: 1 }]))
			.toBe(`export interface Root {
  "first-name": string;
  "2fa": boolean;
  ok: (string | number | null)[];
  éclair: number;
}
`);
	});

	it('handles roots that are not plain objects', () => {
		expect(typesOf(['x'])).toBe('export type Root = string;\n');
		expect(typesOf([[]])).toBe('export type Root = unknown[];\n');
		expect(typesOf([{}])).toBe('export type Root = Record<string, unknown>;\n');
		expect(typesOf([null, 1])).toBe('export type Root = number | null;\n');
		expect(typesOf([{ a: 1 }, null])).toBe(`export type Root = RootObject | null;

export interface RootObject {
  a: number;
}
`);
		expect(typesOf([[{ a: 1 }]], { rootName: 'users' })).toContain('export type Users = User[];');
	});

	it('avoids clashing and built-in names', () => {
		const types = typesOf([
			{
				user: { address: { zip: 1 } },
				company: { address: { zip: 'x', country: 'UK' } },
				date: { y: 2024 },
				string: { s: 1 },
			},
		]);
		expect(types).toContain('user: User;');
		expect(types).toContain('export interface Address {\n  zip: number;\n}');
		expect(types).toContain('export interface CompanyAddress {\n  zip: string;\n  country: string;\n}');
		expect(types).toContain('date: RootDate;');
		expect(types).toContain('string: RootString;');
	});

	it('names list items in the singular', () => {
		const types = typesOf([
			{
				categories: [{ id: 1 }],
				addresses: [{ id: 'a' }],
				people: [{ name: 'x' }],
				data: [{ v: 1 }],
				status: [{ code: 1 }],
				children: [{ name: 'c', age: 3 }],
			},
		]);
		for (const name of ['Category', 'Address', 'Person', 'DataItem', 'StatusItem', 'Child']) {
			expect(types).toContain(`export interface ${name} {`);
		}
	});

	it('cleans up the root name', () => {
		expect(typesOf([{ a: 1 }], { rootName: 'api response' })).toContain('export interface ApiResponse {');
		expect(typesOf([{ a: 1 }], { rootName: '' })).toContain('export interface Root {');
		expect(typesOf([{ a: 1 }], { rootName: '2024 data' })).toContain('export interface Root2024Data {');
	});
});

describe('names', () => {
	it('converts keys to PascalCase', () => {
		expect(pascalCase('shipping_address')).toBe('ShippingAddress');
		expect(pascalCase('userID')).toBe('UserID');
		expect(pascalCase('first-name')).toBe('FirstName');
		expect(pascalCase('ünïcode key')).toBe('ÜnïcodeKey');
		expect(pascalCase('--')).toBe('');
	});

	it('makes singular names', () => {
		expect(singular('Categories')).toBe('Category');
		expect(singular('Boxes')).toBe('Box');
		expect(singular('Statuses')).toBe('Status');
		expect(singular('OrderLines')).toBe('OrderLine');
		expect(singular('People')).toBe('Person');
		expect(singular('Movies')).toBe('Movie');
		expect(singular('Status')).toBe('StatusItem');
		expect(singular('Data')).toBe('DataItem');
		expect(singular('News')).toBe('NewsItem');
		expect(singular('Root')).toBe('RootItem');
	});

	it('finds the words names end with', () => {
		expect(commonSuffix(['ShippingAddress', 'BillingAddress'])).toBe('Address');
		expect(commonSuffix(['HomeAddress', 'Address'])).toBe('Address');
		expect(commonSuffix(['Customer', 'Seller'])).toBe('');
		expect(commonSuffix(['Item'])).toBe('Item');
	});
});

describe('samples', () => {
	it('reads one sample or several in a row', () => {
		expect(parseSamples('{"a": 1}')).toEqual([{ a: 1 }]);
		expect(parseSamples('{"a": 1}\n{"a": 2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
		expect(parseSamples('{"a": "}{"}, {"b": [1, {"c": "]"}]}  3 "x" true null')).toEqual([
			{ a: '}{' },
			{ b: [1, { c: ']' }] },
			3,
			'x',
			true,
			null,
		]);
		expect(inferFromText('{"a": 1}\n{"b": 2}').samples).toBe(2);
	});

	it('says which sample is broken, with the line in the whole input', () => {
		expect(() => parseSamples('')).toThrow('Paste one or more JSON samples.');
		expect(() => parseSamples('{"a": 1}\n{"a": 2,}\n')).toThrow(
			/^Sample 2: Invalid JSON: .*\(line 2, column \d+\)$/,
		);
		expect(() => parseSamples('{"a": 1')).toThrow(/^Invalid JSON: .*line 1/);
	});

	it('copes with large inputs', () => {
		const rows = Array.from({ length: 20000 }, (_, i) => ({
			id: i,
			name: `Item ${i}`,
			price: i % 3 ? i / 4 : i,
			tags: i % 2 ? ['a'] : [],
			extra: i % 5 ? undefined : { note: 'x' },
		}));
		const started = performance.now();
		const result = inferFromText(JSON.stringify(rows));
		expect(performance.now() - started).toBeLessThan(2000);
		expect(result.typescript).toContain('price: number;');
		expect(result.typescript).toContain('extra?: Extra;');
	});
});

describe('counts', () => {
	it('count samples, declarations and definitions', () => {
		const result = inferFromText(SAMPLE);
		expect([result.samples, result.types, result.definitions]).toEqual([1, 5, 4]);
		const inline = inferFromText(SAMPLE, { inline: true });
		expect([inline.types, inline.definitions]).toEqual([1, 0]);
	});
});

describe('Zod and Go output', () => {
	it('writes Zod schemas in dependency order', () => {
		const zod = inferFromText(SAMPLE).zod;
		expect(zod.startsWith("import { z } from 'zod';")).toBe(true);
		expect(zod.indexOf('export const AddressSchema')).toBeLessThan(
			zod.indexOf('export const RootItemSchema'),
		);
		expect(zod).toContain('billingAddress: AddressSchema.optional(),');
		expect(zod).toContain('notes: z.string().nullable(),');
		expect(zod).toContain('email: z.string().email(),');
		expect(zod).toContain('export const RootSchema = z.array(RootItemSchema);');
		expect(zod).toContain('export type Root = z.infer<typeof RootSchema>;');
	});
	it('orders a shared type before every user', () => {
		const zod = inferFromText('{"a":{"x":{"k":1}},"b":{"y":{"k":2},"z":1}}').zod;
		expect(zod.indexOf('XSchema =')).toBeLessThan(zod.indexOf('BSchema ='));
		expect(zod.indexOf('XSchema =')).toBeLessThan(zod.indexOf('ASchema ='));
	});
	it('writes inline Zod and unions', () => {
		const zod = inferFromText('[{"v":1,"o":{"k":true}},{"v":"a","o":{"k":false}}]', { inline: true }).zod;
		expect(zod).toContain('v: z.union([z.string(), z.number().int()]),');
		expect(zod).toContain('o: z.object({');
	});
	it('writes Go structs', () => {
		const go = inferFromText(SAMPLE).go;
		expect(go).toContain('import "time"');
		expect(go).toContain('type Root []RootItem');
		expect(go).toMatch(/ID +string +`json:"id"`/);
		expect(go).toMatch(/BillingAddress +\*Address +`json:"billingAddress,omitempty"`/);
		expect(go).toMatch(/Notes +\*string +`json:"notes"`/);
		const plain = inferFromText('{"user_id":1,"2fa":true,"meta":{},"mixed":[1,"a"]}').go;
		expect(plain).not.toContain('import');
		expect(plain).toMatch(/UserID +int64/);
		expect(plain).toMatch(/X2fa +bool/);
		expect(plain).toMatch(/Meta +map\[string\]any/);
		expect(plain).toMatch(/Mixed +\[\]any/);
	});
});
