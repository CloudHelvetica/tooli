import { describe, expect, it } from 'vitest';
import { formatJson, jsonStats, parseJson } from './logic';

describe('json formatter', () => {
	it('pretty-prints with the chosen indent', () => {
		expect(formatJson('{"a":1,"b":[1,2]}')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
		expect(formatJson('{"a":1}', { indent: '4' })).toBe('{\n    "a": 1\n}');
		expect(formatJson('{"a":1}', { indent: 'tab' })).toBe('{\n\t"a": 1\n}');
	});

	it('minifies', () => {
		expect(formatJson('{\n  "a" : [ 1, 2 ],\n  "b" : "x y"\n}', { indent: 'min' })).toBe(
			'{"a":[1,2],"b":"x y"}',
		);
	});

	it('sorts keys recursively without reordering arrays', () => {
		expect(formatJson('{"b":{"z":1,"a":2},"a":[{"y":1,"x":2},3]}', { indent: 'min', sortKeys: true })).toBe(
			'{"a":[{"x":2,"y":1},3],"b":{"a":2,"z":1}}',
		);
	});

	it('keeps a __proto__ key when sorting', () => {
		expect(formatJson('{"b":1,"__proto__":{"x":1}}', { indent: 'min', sortKeys: true })).toBe(
			'{"__proto__":{"x":1},"b":1}',
		);
	});

	it('returns empty output for empty input and accepts scalars', () => {
		expect(formatJson('  \n ')).toBe('');
		expect(formatJson(' "hi" ')).toBe('"hi"');
		expect(formatJson('null')).toBe('null');
	});

	it('reports the line and column of a syntax error', () => {
		expect(() => parseJson('{\n  "a": 1,\n  "b": oops\n}')).toThrow(
			'Invalid JSON: Unexpected "o" (line 3, column 8)',
		);
		expect(() => formatJson('{"a":1,}')).toThrow('Trailing comma before } (line 1, column 8)');
		expect(() => formatJson('{"a":')).toThrow('Unexpected end of input (line 1, column 6)');
		expect(() => formatJson('[1, 2\r\n, 03]')).toThrow('(line 2, column 4)');
		expect(() => formatJson("{'a': 1}")).toThrow('Expected a double-quoted property name (line 1, column 2)');
		expect(() => formatJson('{"a": "x\ny"}')).toThrow(/line break .*\(line 1, column 9\)/);
		expect(() => formatJson('{} []')).toThrow('after the end of the JSON value (line 1, column 4)');
	});

	it('agrees with JSON.parse on what is valid', () => {
		for (const ok of ['-0.5e+10', '"\\u00e9\\n\\/"', '[[],{},[{}]]', ' {"a" : [ true , false , null ] } ']) {
			expect(() => parseJson(ok)).not.toThrow();
		}
		for (const bad of ['01', '1.', '.5', '+1', '"\\x"', '[1 2]', '{"a" 1}', 'tru', 'NaN', '"a', '{"a":1']) {
			expect(() => parseJson(bad)).toThrow(/^Invalid JSON: .* \(line 1, column \d+\)$/);
		}
	});

	it('computes stats', () => {
		expect(jsonStats('{"a":{"b":[1,{"c":2}]},"d":"é"}')).toEqual({ bytes: 32, keys: 4, depth: 4 });
		expect(jsonStats('42')).toEqual({ bytes: 2, keys: 0, depth: 0 });
		expect(jsonStats('[]')).toEqual({ bytes: 2, keys: 0, depth: 1 });
	});
});
