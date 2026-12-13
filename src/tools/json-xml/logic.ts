import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';

/** Attributes become keys with this prefix, e.g. `<a id="1"/>` ⇄ `{ "a": { "@_id": "1" } }`. */
export const ATTRIBUTE_PREFIX = '@_';
/** Text of an element that also has attributes or children. */
export const TEXT_KEY = '#text';

export type Direction = 'json-xml' | 'xml-json';

export const SAMPLES: Record<Direction, string> = {
	'json-xml': `{
  "library": {
    "@_city": "Oslo",
    "book": [
      { "@_id": "1", "title": "Dune", "year": 1965 },
      { "@_id": "2", "title": "Neuromancer", "year": 1984 }
    ]
  }
}`,
	'xml-json': `<?xml version="1.0" encoding="UTF-8"?>
<library city="Oslo">
  <book id="1">
    <title>Dune</title>
    <year>1965</year>
  </book>
  <book id="2">
    <title>Neuromancer</title>
    <year>1984</year>
  </book>
</library>`,
};

function indentUnit(indent: number): string {
	return ' '.repeat(Math.min(Math.max(Math.trunc(indent) || 0, 0), 8));
}

/** XML needs exactly one named root element; wrap anything else in `<root>`. */
function withRoot(value: unknown): Record<string, unknown> {
	if (Array.isArray(value)) return { root: { item: value } };
	if (value === null || typeof value !== 'object') return { root: value ?? '' };
	const keys = Object.keys(value).filter((key) => !key.startsWith('?'));
	const only = keys.length === 1 ? (value as Record<string, unknown>)[keys[0] as string] : undefined;
	const singleRoot =
		keys.length === 1 && !(keys[0] as string).startsWith(ATTRIBUTE_PREFIX) && !Array.isArray(only);
	return singleRoot ? (value as Record<string, unknown>) : { root: value };
}

/** Convert JSON text to formatted XML. Keys starting with `@_` become attributes. */
export function jsonToXml(json: string, indent = 2): string {
	if (json.trim() === '') return '';
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch (err) {
		throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	const builder = new XMLBuilder({
		ignoreAttributes: false,
		attributeNamePrefix: ATTRIBUTE_PREFIX,
		textNodeName: TEXT_KEY,
		format: indent > 0,
		indentBy: indentUnit(indent),
		suppressBooleanAttributes: false,
	});
	const xml = String(builder.build(withRoot(value))).trim();
	const valid = XMLValidator.validate(xml);
	if (valid !== true) {
		throw new Error(
			`This JSON cannot be written as XML — a key is not a valid element or attribute name (${valid.err.msg})`,
		);
	}
	return xml;
}

/** Convert XML text to JSON. Attributes are kept with an `@_` prefix. */
export function xmlToJson(xml: string, indent = 2): string {
	if (xml.trim() === '') return '';
	const valid = XMLValidator.validate(xml);
	if (valid !== true) {
		throw new Error(`Invalid XML: ${valid.err.msg} (line ${valid.err.line}, column ${valid.err.col})`);
	}
	const parser = new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: ATTRIBUTE_PREFIX,
		textNodeName: TEXT_KEY,
		ignoreDeclaration: true,
		// Keep "007" and "+47…" as strings instead of silently turning them into numbers.
		numberParseOptions: { leadingZeros: false, hex: false, skipLike: /^\+/ },
	});
	return JSON.stringify(parser.parse(xml), null, indentUnit(indent));
}

export function convert(input: string, direction: Direction, indent = 2): string {
	return direction === 'json-xml' ? jsonToXml(input, indent) : xmlToJson(input, indent);
}
