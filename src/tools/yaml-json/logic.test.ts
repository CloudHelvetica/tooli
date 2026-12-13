import { describe, expect, it } from 'vitest';
import { convert, jsonToYaml, SAMPLES, yamlToJson } from './logic';

describe('yaml ⇄ json', () => {
	it('converts YAML to JSON', () => {
		expect(yamlToJson('a: 1\nb:\n  - x\n  - true\nc: null\n')).toBe(
			'{\n  "a": 1,\n  "b": [\n    "x",\n    true\n  ],\n  "c": null\n}',
		);
		expect(yamlToJson('a: 1', 4)).toBe('{\n    "a": 1\n}');
	});

	it('converts JSON to YAML with the chosen indent', () => {
		expect(jsonToYaml('{"a":{"b":[1,"two"]},"c":"x: y"}')).toBe('a:\n  b:\n    - 1\n    - two\nc: "x: y"\n');
		expect(jsonToYaml('{"a":{"b":1}}', 4)).toBe('a:\n    b: 1\n');
	});

	it('resolves anchors, aliases and merge-free block scalars', () => {
		const json = yamlToJson('base: &b\n  x: 1\ncopy: *b\ntext: |\n  one\n  two\n');
		expect(JSON.parse(json)).toEqual({ base: { x: 1 }, copy: { x: 1 }, text: 'one\ntwo\n' });
	});

	it('turns a multi-document stream into an array', () => {
		expect(JSON.parse(yamlToJson('a: 1\n---\nb: 2\n'))).toEqual([{ a: 1 }, { b: 2 }]);
	});

	it('round-trips the samples', () => {
		const fromYaml = JSON.parse(yamlToJson(SAMPLES['yaml-json']));
		expect(fromYaml).toEqual(JSON.parse(SAMPLES['json-yaml']));
		expect(JSON.parse(yamlToJson(jsonToYaml(SAMPLES['json-yaml'])))).toEqual(fromYaml);
	});

	it('does not wrap long strings and keeps ambiguous strings quoted', () => {
		const long = 'word '.repeat(40).trim();
		expect(jsonToYaml(JSON.stringify({ long, yes: 'true', n: '12' }))).toBe(
			`long: ${long}\nyes: "true"\nn: "12"\n`,
		);
	});

	it('returns empty output for empty input', () => {
		expect(convert(' \n', 'yaml-json')).toBe('');
		expect(convert('', 'json-yaml')).toBe('');
		expect(convert('# only a comment', 'yaml-json')).toBe('');
		expect(convert('~', 'yaml-json')).toBe('null');
	});

	it('rejects invalid input with a clear message', () => {
		expect(() => yamlToJson('a: [1, 2\nb: 3')).toThrow(/^Invalid YAML: .*line \d+/s);
		expect(() => yamlToJson('a: 1\n b: 2')).toThrow(/^Invalid YAML/);
		expect(() => jsonToYaml('{a: 1}')).toThrow(/^Invalid JSON/);
	});
});
