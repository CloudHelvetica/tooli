import { describe, expect, it } from 'vitest';
import {
	formatRule,
	formatSchema,
	inferSchema,
	parseRule,
	parseSchema,
	validate,
	type ColumnType,
	type Constraints,
	type Field,
} from './schema';

const field = (type: ColumnType, extra: Partial<Field> = {}): Field => ({
	name: 'x',
	type,
	constraints: {},
	...extra,
});
const check = (f: Field, ...values: string[]) =>
	validate(
		['x'],
		values.map((v) => [v]),
		{ fields: [f], missingValues: [''] },
	).issues.map((i) => `${i.value}: ${i.message}`);
const constrained = (type: ColumnType, constraints: Constraints, ...values: string[]) =>
	check(field(type, { constraints }), ...values);

describe('validate', () => {
	it('checks types', () => {
		expect(check(field('integer'), '1', '-20', '1.5', 'x')).toEqual([
			'1.5: Not a whole number',
			'x: Not a whole number',
		]);
		expect(check(field('number'), '1', '-.5', '1e3', '1,5')).toEqual(['1,5: Not a number']);
		expect(check(field('number', { decimalChar: ',', groupChar: '.' }), '1.234,5', '7', '1.23')).toEqual([
			'1.23: Not a number',
		]);
		expect(check(field('boolean'), 'Yes', '0', 'maybe')).toEqual(['maybe: Not yes or no']);
		expect(check(field('email'), 'a.b+c@x.co', 'a@b', 'a b@x.co')).toHaveLength(2);
		expect(check(field('uri'), 'https://x.org/a', 'x.org')).toEqual(['x.org: Not a web address']);
		expect(check(field('uuid'), '0b6f3a0e-7a3c-4f0e-9c1d-2f1f0b7f9a11', '1')).toHaveLength(1);
	});

	it('checks dates, including whether they exist', () => {
		expect(check(field('date'), '2026-02-28', '2026-02-30', '28.02.2026')).toEqual([
			'2026-02-30: This date does not exist',
			'28.02.2026: Not a date like YYYY-MM-DD',
		]);
		expect(check(field('date', { format: '%d.%m.%Y' }), '28.02.2026', '31.04.2026')).toHaveLength(1);
		expect(check(field('datetime'), '2026-12-21T10:00:00Z', '2026-12-21 25:00')).toHaveLength(1);
		expect(check(field('date', { format: 'any' }), 'Dec 21, 2026', 'soon')).toHaveLength(1);
		expect(() => check(field('date', { format: '%Q' }), 'x')).toThrow(/%Q/);
	});

	it('checks constraints', () => {
		expect(
			constrained('string', { required: true, minLength: 2, maxLength: 3 }, '', 'a', 'ab', 'abcd'),
		).toEqual([': Required, but empty', 'a: Shorter than 2 characters', 'abcd: Longer than 3 characters']);
		expect(constrained('number', { minimum: 1, maximum: 5 }, '0', '3', '6')).toEqual([
			'0: Less than 1',
			'6: More than 5',
		]);
		expect(constrained('date', { minimum: '2026-01-01' }, '2025-12-31', '2026-01-01')).toHaveLength(1);
		expect(constrained('string', { pattern: '[A-Z]{2}|x' }, 'CH', 'CHE', 'x')).toEqual([
			'CHE: Does not match [A-Z]{2}|x',
		]);
		expect(constrained('string', { enum: ['new', 'paid'] }, 'new', 'old')).toEqual([
			'old: Not one of: new, paid',
		]);
		expect(constrained('string', { unique: true }, 'a', 'b', 'a', '')).toEqual([
			'a: Must be unique, but row 1 has it too',
		]);
		expect(() => constrained('string', { pattern: '(' }, 'a')).toThrow(/not a valid regular expression/);
	});

	it('compares columns by name and counts bad rows', () => {
		const schema = {
			fields: [field('integer', { name: 'b' }), field('string', { name: 'c' })],
			missingValues: [''],
		};
		const result = validate(
			['a', 'b'],
			[
				['1', 'x'],
				['2', '3'],
			],
			schema,
			{ limit: 2 },
		);
		expect(result.issues.map((i) => [i.row, i.name, i.message])).toEqual([
			[-1, 'c', 'This column is missing'],
			[-1, 'a', 'This column is not in the schema'],
		]);
		expect(result).toMatchObject({ total: 3, badRows: 1 });
	});
});

describe('inferSchema', () => {
	const infer = (name: string, ...values: string[]) =>
		inferSchema(
			[name],
			values.map((v) => [v]),
		).fields[0]!;

	it('guesses types', () => {
		expect(infer('id', '1', '2', '3')).toEqual({
			name: 'id',
			type: 'integer',
			constraints: { required: true, unique: true },
		});
		expect(infer('n', '1', '2.5', '')).toMatchObject({ type: 'number', constraints: {} });
		expect(infer('n', '1,234.50', '7')).toMatchObject({ type: 'number', groupChar: ',' });
		expect(infer('n', '1.234,50', '7,5')).toMatchObject({ type: 'number', decimalChar: ',', groupChar: '.' });
		expect(infer('d', '2026-12-21')).toMatchObject({ type: 'date' });
		expect(infer('d', '21/12/2026', '01/02/2026')).toMatchObject({ format: '%d/%m/%Y' });
		expect(infer('d', '12/21/2026', '01/02/2026')).toMatchObject({ format: '%m/%d/%Y' });
		expect(infer('m', 'a@x.org', 'b@x.org')).toMatchObject({ type: 'email' });
		expect(infer('b', 'yes', 'no', 'Yes')).toMatchObject({ type: 'boolean' });
		expect(infer('t', 'hello')).toMatchObject({ type: 'string' });
		expect(infer('t', '', '')).toEqual({ name: 't', type: 'string', constraints: {} });
	});

	it('keeps codes as text, and outvotes a few bad values', () => {
		expect(infer('zip', '01234', '56789').type).toBe('string');
		expect(infer('phone', '+41791234567').type).toBe('string');
		expect(infer('n', ...Array.from({ length: 19 }, (_, i) => String(i + 1)), 'oops').type).toBe('integer');
	});
});

describe('schema files', () => {
	it('round-trips through Table Schema', () => {
		const schema = {
			fields: [
				field('email', { constraints: { required: true, unique: true } }),
				field('date', { name: 'd', format: '%d.%m.%Y' }),
				field('number', { name: 'n', decimalChar: ',', constraints: { minimum: 0 } }),
			],
			missingValues: ['', 'NA'],
		};
		const text = formatSchema(schema);
		expect(JSON.parse(text).fields[0]).toEqual({
			name: 'x',
			type: 'string',
			format: 'email',
			constraints: { required: true, unique: true },
		});
		expect(parseSchema(text)).toEqual(schema);
	});

	it('reads data packages and primary keys', () => {
		const schema = { fields: [{ name: 'id', type: 'integer' }, { name: 'y' }], primaryKey: 'id' };
		expect(parseSchema(JSON.stringify({ resources: [{ schema }] })).fields).toEqual([
			{ name: 'id', type: 'integer', constraints: { required: true, unique: true } },
			{ name: 'y', type: 'string', constraints: {} },
		]);
	});

	it('explains files that are not schemas', () => {
		expect(() => parseSchema('{')).toThrow(/not valid JSON/);
		expect(() => parseSchema('{"properties":{}}')).toThrow(/JSON Schema/);
		expect(() => parseSchema('[]')).toThrow(/list of "fields"/);
		expect(() => parseSchema('{"fields":[{}]}')).toThrow(/Field 1/);
		expect(() => parseSchema('{"fields":[{"name":"a","type":"geopoint"}]}')).toThrow(/geopoint/);
	});

	it('reads the rule box', () => {
		expect(parseRule('a, b ,')).toEqual({ enum: ['a', 'b'] });
		expect(parseRule('/\\d+/')).toEqual({ pattern: '\\d+' });
		expect(parseRule(' ')).toEqual({});
		expect(formatRule({ enum: ['a', 'b'] })).toBe('a, b');
		expect(formatRule({ pattern: 'x' })).toBe('/x/');
	});
});
