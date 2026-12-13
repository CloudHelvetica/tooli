import { describe, expect, it } from 'vitest';
import { csvToJson, jsonToCsv, parseCsv, SAMPLES, serializeCsv } from './logic';

describe('csv parser', () => {
	it('parses plain rows and ignores the trailing newline', () => {
		expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
			['a', 'b', 'c'],
			['1', '2', '3'],
		]);
		expect(parseCsv('')).toEqual([]);
	});

	it('handles quoted fields: delimiters, escaped quotes and line breaks', () => {
		expect(parseCsv('"a,b","say ""hi""","line1\r\nline2"\r\nx,"",z')).toEqual([
			['a,b', 'say "hi"', 'line1\r\nline2'],
			['x', '', 'z'],
		]);
	});

	it('accepts CRLF, LF and CR row endings, a BOM, and keeps empty fields', () => {
		expect(parseCsv('﻿a,b\r\n1,\r,2\n\n,\n')).toEqual([
			['a', 'b'],
			['1', ''],
			['', '2'],
			['', ''],
		]);
		expect(parseCsv('a\n""\n\nb')).toEqual([['a'], [''], ['b']]);
	});

	it('supports other delimiters', () => {
		expect(parseCsv('a;b,c;"d;e"', ';')).toEqual([['a', 'b,c', 'd;e']]);
		expect(parseCsv('a\tb c\t"d\te"', '\t')).toEqual([['a', 'b c', 'd\te']]);
	});

	it('reports an unterminated quote with its line', () => {
		expect(() => parseCsv('a,b\n1,"oops\n2,3')).toThrow('Unterminated quoted field starting on line 2.');
		expect(() => parseCsv('a', '')).toThrow(/delimiter/);
	});
});

describe('csv ⇄ json', () => {
	it('uses the header row for keys, padding short rows and naming extra columns', () => {
		expect(JSON.parse(csvToJson('id,name\n1,Ada\n2\n3,Bob,extra'))).toEqual([
			{ id: '1', name: 'Ada', column_3: '' },
			{ id: '2', name: '', column_3: '' },
			{ id: '3', name: 'Bob', column_3: 'extra' },
		]);
		expect(JSON.parse(csvToJson('a,a,\n1,2,3'))).toEqual([{ a: '1', a_2: '2', column_3: '3' }]);
	});

	it('returns arrays when there is no header', () => {
		expect(csvToJson('a;b\n1;2', { delimiter: ';', header: false, indent: 0 })).toBe('[["a","b"],["1","2"]]');
		expect(csvToJson('  \n')).toBe('');
		expect(csvToJson('only,a,header\n')).toBe('[]');
	});

	it('serialises objects, quoting only where needed', () => {
		const json =
			'[{"a":1,"b":"x,y"},{"a":"say \\"hi\\"","c":true,"b":null},{"b":"two\\nlines","d":{"k":[1]}}]';
		expect(jsonToCsv(json)).toBe('a,b,c,d\n1,"x,y",,\n"say ""hi""",,true,\n,"two\nlines",,"{""k"":[1]}"');
		expect(jsonToCsv('[{"a":"x,y","b":"p;q"}]', { delimiter: ';', header: false })).toBe('x,y;"p;q"');
	});

	it('accepts a single object and arrays of arrays', () => {
		expect(jsonToCsv('{"a":1,"b":2}')).toBe('a,b\n1,2');
		expect(jsonToCsv('[["a","b"],[1," padded "]]')).toBe('a,b\n1," padded "');
		expect(jsonToCsv('[]')).toBe('');
	});

	it('round-trips the samples', () => {
		const rows = parseCsv(SAMPLES['csv-json']);
		expect(parseCsv(jsonToCsv(SAMPLES['json-csv']))).toEqual(rows);
		expect(parseCsv(serializeCsv(rows, '\t', '\r\n'), '\t')).toEqual(rows);
		expect(JSON.parse(csvToJson(SAMPLES['csv-json']))).toHaveLength(3);
	});

	it('rejects JSON that is not tabular', () => {
		expect(() => jsonToCsv('{oops')).toThrow(/^Invalid JSON/);
		expect(() => jsonToCsv('42')).toThrow(/array of objects/);
		expect(() => jsonToCsv('[{"a":1},2]')).toThrow(/Item 2 is not an object/);
	});
});
