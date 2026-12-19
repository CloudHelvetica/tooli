import { describe, expect, it } from 'vitest';
import {
	convertValue,
	displayValue,
	gridToRows,
	jsonValue,
	lastStatement,
	normalizeRows,
	parseJsonRecords,
	quoteIdent,
	scaleDecimal,
	sourceKind,
	tableName,
} from './logic';

describe('sourceKind', () => {
	it('goes by extension', () => {
		expect(sourceKind('a.CSV')).toBe('csv');
		expect(sourceKind('a.tsv')).toBe('csv');
		expect(sourceKind('a.jsonl')).toBe('json');
		expect(sourceKind('a.parquet')).toBe('parquet');
		expect(sourceKind('a.xlsx')).toBe('excel');
		expect(sourceKind('a.db')).toBe('sqlite');
		expect(sourceKind('a.pdf')).toBeUndefined();
	});

	it('recognises SQLite and Parquet by their first bytes', () => {
		const sqlite = new TextEncoder().encode('SQLite format 3\0');
		expect(sourceKind('data.bin', sqlite)).toBe('sqlite');
		expect(sourceKind('data', new Uint8Array([0x50, 0x41, 0x52, 0x31, 0]))).toBe('parquet');
	});
});

describe('tableName', () => {
	it('makes a plain identifier from a file name', () => {
		expect(tableName('Sales Report (2024).csv')).toBe('sales_report_2024');
		expect(tableName('Café.json')).toBe('cafe');
		expect(tableName('2024.csv')).toBe('t_2024');
		expect(tableName('order.csv')).toBe('t_order');
		expect(tableName('….csv')).toBe('data');
	});

	it('avoids names already taken', () => {
		expect(tableName('a.csv', ['a', 'a_2'])).toBe('a_3');
	});
});

describe('quoteIdent', () => {
	it('doubles quotes', () => expect(quoteIdent('a"b')).toBe('"a""b"'));
});

describe('parseJsonRecords', () => {
	it('reads an array of objects', () => {
		expect(parseJsonRecords('[{"a":1},{"b":2}]')).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it('reads newline-delimited JSON', () => {
		expect(parseJsonRecords('{"a":1}\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
	});

	it('finds the array inside a wrapper object', () => {
		expect(parseJsonRecords('{"meta":{"n":2},"data":[{"a":1},{"a":2}]}')).toEqual([{ a: 1 }, { a: 2 }]);
	});

	it('reads GeoJSON features', () => {
		const geo = {
			type: 'FeatureCollection',
			features: [{ type: 'Feature', properties: { name: 'x' }, geometry: null }],
		};
		expect(parseJsonRecords(JSON.stringify(geo))).toEqual([{ name: 'x', geometry: null }]);
	});

	it('wraps scalars', () => {
		expect(parseJsonRecords('[1,2]')).toEqual([{ value: 1 }, { value: 2 }]);
	});

	it('explains bad JSON', () => {
		expect(() => parseJsonRecords('{oops')).toThrow(/isn’t valid JSON/);
		expect(() => parseJsonRecords('{"a":1}\n{oops}')).toThrow(/Line 2/);
		expect(() => parseJsonRecords('  ')).toThrow(/empty/);
	});
});

describe('normalizeRows', () => {
	it('fills missing columns with null and keeps consistent types', () => {
		const { columns, rows } = normalizeRows([{ a: 1, b: 'x' }, { a: 2 }]);
		expect(columns).toEqual(['a', 'b']);
		expect(rows).toEqual([
			{ a: 1, b: 'x' },
			{ a: 2, b: null },
		]);
	});

	it('turns mixed columns, nested values and big integers into text', () => {
		const { rows } = normalizeRows([
			{ a: 1, n: { x: 1 }, big: 2n ** 60n, small: 5n },
			{ a: 'two', n: [1], big: null, small: 6n },
		]);
		expect(rows[0]).toEqual({ a: '1', n: '{"x":1}', big: '1152921504606846976', small: 5 });
		expect(rows[1]).toEqual({ a: 'two', n: '[1]', big: null, small: 6 });
	});

	it('drops non-finite numbers', () => {
		expect(normalizeRows([{ a: NaN }]).rows[0].a).toBeNull();
	});
});

describe('gridToRows', () => {
	it('uses the first row as headers, naming blanks and repeats', () => {
		expect(gridToRows([['name', '', 'name'], ['Ada', 1, 'x'], ['Grace']])).toEqual([
			{ name: 'Ada', column2: 1, name_2: 'x' },
			{ name: 'Grace', column2: null, name_2: null },
		]);
		expect(gridToRows([])).toEqual([]);
	});
});

describe('displayValue and jsonValue', () => {
	it('shows NULL, dates and nested values', () => {
		expect(displayValue(null)).toBe('NULL');
		expect(displayValue(new Date('2024-01-02T03:04:05Z'))).toBe('2024-01-02 03:04:05');
		expect(displayValue({ a: 1n })).toBe('{"a":"1"}');
		expect(displayValue(1.5)).toBe('1.5');
	});

	it('keeps big integers exact in JSON', () => {
		expect(jsonValue(5n)).toBe(5);
		expect(jsonValue(2n ** 60n)).toBe('1152921504606846976');
		expect(jsonValue({ toJSON: () => ({ x: 2n }) })).toEqual({ x: 2 });
	});
});

describe('lastStatement', () => {
	it('returns the last statement without comments or semicolon', () => {
		expect(lastStatement("CREATE TABLE t AS SELECT 1; -- note; here\nSELECT ';' AS x FROM t;")).toBe(
			"SELECT ';' AS x FROM t",
		);
		expect(lastStatement('/* a; b */ SELECT 1')).toBe('SELECT 1');
		expect(lastStatement('  ')).toBe('');
	});
});

describe('scaleDecimal and convertValue', () => {
	it('places the decimal point', () => {
		expect(scaleDecimal('1250', 2)).toBe('12.50');
		expect(scaleDecimal('-5', 2)).toBe('-0.05');
		expect(scaleDecimal('0', 2)).toBe('0.00');
		expect(scaleDecimal('-0', 0)).toBe('0');
		expect(scaleDecimal('123456789012345678901234567890', 0)).toBe('123456789012345678901234567890');
	});

	it('converts timestamps, dates and decimals', () => {
		expect(convertValue(0, 'timestamp')).toEqual(new Date(0));
		expect(convertValue(86_400_000n, 'date')).toEqual(new Date(86_400_000));
		expect(convertValue({ toJSON: () => '1250' }, 'decimal', 2)).toBe('12.50');
		expect(convertValue(null, 'decimal', 2)).toBeNull();
		expect(convertValue(5, 'plain')).toBe(5);
	});

	it('shows midnight dates without a time', () => {
		expect(displayValue(new Date('2024-05-06T00:00:00Z'))).toBe('2024-05-06');
		expect(displayValue({ toJSON: () => '7' })).toBe('7');
	});
});
