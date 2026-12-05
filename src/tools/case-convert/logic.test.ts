import { describe, expect, it } from 'vitest';
import {
	CASES,
	camelCase,
	constantCase,
	dotCase,
	kebabCase,
	pascalCase,
	sentenceCase,
	slug,
	snakeCase,
	splitWords,
	titleCase,
} from './logic';

describe('case-convert', () => {
	it('splits camelCase, acronyms, digits and separators', () => {
		expect(splitWords('parseHTTPResponse')).toEqual(['parse', 'HTTP', 'Response']);
		expect(splitWords('XMLHttpRequest')).toEqual(['XML', 'Http', 'Request']);
		expect(splitWords('user_id2Name')).toEqual(['user', 'id2', 'Name']);
		expect(splitWords('  --foo.bar/baz qux__')).toEqual(['foo', 'bar', 'baz', 'qux']);
		expect(splitWords("don't panic")).toEqual(['dont', 'panic']);
		expect(splitWords(' -_- ')).toEqual([]);
	});

	it('converts to programmer cases', () => {
		const input = 'parseHTTPResponse v2';
		expect(camelCase(input)).toBe('parseHttpResponseV2');
		expect(pascalCase(input)).toBe('ParseHttpResponseV2');
		expect(snakeCase(input)).toBe('parse_http_response_v2');
		expect(constantCase(input)).toBe('PARSE_HTTP_RESPONSE_V2');
		expect(kebabCase(input)).toBe('parse-http-response-v2');
		expect(dotCase(input)).toBe('parse.http.response.v2');
	});

	it('converts each line separately', () => {
		expect(snakeCase('firstName\n\nLast-Name')).toBe('first_name\n\nlast_name');
	});

	it('keeps punctuation in title and sentence case', () => {
		expect(titleCase("the QUICK brown fox's den, part-two")).toBe("The Quick Brown Fox's Den, Part-Two");
		expect(sentenceCase('hello WORLD. how are you? fine!\nnew line')).toBe(
			'Hello world. How are you? Fine!\nNew line',
		);
	});

	it('builds ASCII slugs', () => {
		expect(slug('Crème Brûlée & Straße — 10% off!')).toBe('creme-brulee-strasse-10-off');
		expect(slug('日本語')).toBe('');
	});

	it('handles unicode letters and empty input', () => {
		expect(camelCase('élan vital')).toBe('élanVital');
		for (const c of CASES) expect(c.convert('')).toBe('');
	});
});
