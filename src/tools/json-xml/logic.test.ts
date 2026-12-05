import { describe, expect, it } from 'vitest';
import { convert, jsonToXml, SAMPLES, xmlToJson } from './logic';

describe('json ⇄ xml', () => {
	it('converts JSON to formatted XML with attributes', () => {
		expect(jsonToXml('{"note":{"@_id":"7","to":"Ann","body":"Hi & bye"}}')).toBe(
			'<note id="7">\n  <to>Ann</to>\n  <body>Hi &amp; bye</body>\n</note>',
		);
	});

	it('converts XML to JSON, keeping attributes and repeating elements', () => {
		const json = xmlToJson('<?xml version="1.0"?><list kind="x"><item>1</item><item>two</item></list>');
		expect(JSON.parse(json)).toEqual({ list: { '@_kind': 'x', item: [1, 'two'] } });
	});

	it('round-trips the samples', () => {
		const xml = jsonToXml(SAMPLES['json-xml']);
		expect(JSON.parse(xmlToJson(xml))).toEqual(JSON.parse(xmlToJson(SAMPLES['xml-json'])));
		expect(xml).toBe(SAMPLES['xml-json'].split('\n').slice(1).join('\n'));
	});

	it('wraps values that have no single root element', () => {
		expect(jsonToXml('{"a":1,"b":2}')).toBe('<root>\n  <a>1</a>\n  <b>2</b>\n</root>');
		expect(jsonToXml('[1,2]')).toBe('<root>\n  <item>1</item>\n  <item>2</item>\n</root>');
		expect(jsonToXml('"hi"')).toBe('<root>hi</root>');
	});

	it('honours the indent and keeps number-like strings intact', () => {
		expect(jsonToXml('{"a":{"b":1}}', 4)).toBe('<a>\n    <b>1</b>\n</a>');
		expect(xmlToJson('<a><zip>00123</zip><n>1.5</n></a>', 0)).toBe('{"a":{"zip":"00123","n":1.5}}');
	});

	it('returns empty output for empty input', () => {
		expect(convert('  ', 'json-xml')).toBe('');
		expect(convert('', 'xml-json')).toBe('');
	});

	it('rejects invalid input with a clear message', () => {
		expect(() => jsonToXml('{oops}')).toThrow(/^Invalid JSON/);
		expect(() => xmlToJson('<a><b></a>')).toThrow(/^Invalid XML: .*line 1/);
		expect(() => xmlToJson('just text')).toThrow(/^Invalid XML/);
		expect(() => jsonToXml('{"bad key":{"x":1}}')).toThrow(/cannot be written as XML/);
	});
});
