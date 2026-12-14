/**
 * Just enough XML for surgical edits to Office documents: a streaming walker that reports each
 * element with its namespaces and exact offsets, and a splicer that cuts or replaces ranges of the
 * original text. Everything not edited stays byte for byte as it was. No DOM.
 */

export class XmlError extends Error {}

export interface XmlAttribute {
	/** Qualified name as written, e.g. "w:author". */
	name: string;
	local: string;
	/** Namespace URI; "" for unprefixed attributes. */
	ns: string;
	/** Decoded value. */
	value: string;
	/** The attribute with the whitespace before it, for removing it. */
	start: number;
	end: number;
	/** The value between the quotes, for replacing it. */
	valueStart: number;
	valueEnd: number;
	quote: '"' | "'";
}

export interface XmlElement {
	name: string;
	local: string;
	ns: string;
	attributes: XmlAttribute[];
	parent?: XmlElement;
	depth: number;
	/** Offset of "<". */
	start: number;
	/** Offset just after the start tag's ">". */
	openEnd: number;
	selfClosing: boolean;
	/** Offset of the end tag's "</" (equals openEnd for an empty-element tag). Set on close. */
	closeStart: number;
	/** Offset just after the element. Set on close. */
	end: number;
}

export interface XmlVisitor {
	open?(element: XmlElement): void;
	close?(element: XmlElement): void;
}

const NAME = /[^\s/>="']+/y;
const SPACE = /\s*/y;
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** Walk every element of an XML document in order. Throws XmlError if it is not well-formed. */
export function walkXml(text: string, visitor: XmlVisitor): void {
	const stack: { element: XmlElement; namespaces: Map<string, string> }[] = [];
	let namespaces = new Map<string, string>([['xml', XML_NS]]);
	let at = 0;
	let rootSeen = false;
	function fail(what: string): never {
		throw new XmlError(`The XML is not well-formed (${what} near character ${at}).`);
	}
	while (at < text.length) {
		const lt = text.indexOf('<', at);
		if (lt < 0) break;
		at = lt;
		if (text.startsWith('<?', at)) {
			const end = text.indexOf('?>', at + 2);
			if (end < 0) fail('unclosed processing instruction');
			at = end + 2;
		} else if (text.startsWith('<!--', at)) {
			const end = text.indexOf('-->', at + 4);
			if (end < 0) fail('unclosed comment');
			at = end + 3;
		} else if (text.startsWith('<![CDATA[', at)) {
			const end = text.indexOf(']]>', at + 9);
			if (end < 0) fail('unclosed CDATA section');
			at = end + 3;
		} else if (text.startsWith('<!', at)) {
			// A document type declaration; Office files have none, and internal subsets are refused.
			const end = text.indexOf('>', at);
			if (end < 0 || text.slice(at, end).includes('[')) fail('document type declaration');
			at = end + 1;
		} else if (text.startsWith('</', at)) {
			NAME.lastIndex = at + 2;
			const match = NAME.exec(text);
			const open = stack.pop();
			if (!match || !open || match[0] !== open.element.name) fail('mismatched end tag');
			SPACE.lastIndex = at + 2 + match![0].length;
			SPACE.exec(text);
			if (text[SPACE.lastIndex] !== '>') fail('malformed end tag');
			open!.element.closeStart = at;
			open!.element.end = SPACE.lastIndex + 1;
			at = open!.element.end;
			namespaces = stack.at(-1)?.namespaces ?? new Map([['xml', XML_NS]]);
			visitor.close?.(open!.element);
		} else {
			if (rootSeen && stack.length === 0) fail('more than one root element');
			NAME.lastIndex = at + 1;
			const match = NAME.exec(text);
			if (!match) fail('malformed start tag');
			const name = match![0];
			let pos = at + 1 + name.length;
			const raw: Omit<XmlAttribute, 'local' | 'ns'>[] = [];
			let selfClosing = false;
			for (;;) {
				SPACE.lastIndex = pos;
				SPACE.exec(text);
				const spaceStart = pos;
				pos = SPACE.lastIndex;
				const c = text[pos];
				if (c === '>') {
					pos++;
					break;
				}
				if (c === '/' && text[pos + 1] === '>') {
					selfClosing = true;
					pos += 2;
					break;
				}
				if (pos === spaceStart) fail('attributes must be separated by spaces');
				NAME.lastIndex = pos;
				const attribute = NAME.exec(text);
				if (!attribute) fail('malformed attribute');
				pos += attribute![0].length;
				SPACE.lastIndex = pos;
				SPACE.exec(text);
				pos = SPACE.lastIndex;
				if (text[pos] !== '=') fail('attribute without a value');
				SPACE.lastIndex = pos + 1;
				SPACE.exec(text);
				pos = SPACE.lastIndex;
				const quote = text[pos];
				if (quote !== '"' && quote !== "'") fail('unquoted attribute value');
				const close = text.indexOf(quote!, pos + 1);
				if (close < 0) fail('unclosed attribute value');
				const valueText = text.slice(pos + 1, close);
				if (valueText.includes('<')) fail('"<" in an attribute value');
				raw.push({
					name: attribute![0],
					value: decodeEntities(valueText),
					start: spaceStart,
					end: close + 1,
					valueStart: pos + 1,
					valueEnd: close,
					quote: quote as '"' | "'",
				});
				pos = close + 1;
			}
			// Namespace declarations on this element apply to its own name and attributes.
			let scope = namespaces;
			for (const a of raw) {
				if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) {
					if (scope === namespaces) scope = new Map(namespaces);
					scope.set(a.name === 'xmlns' ? '' : a.name.slice(6), a.value);
				}
			}
			const resolve = (qualified: string, isAttribute: boolean) => {
				const colon = qualified.indexOf(':');
				if (colon < 0) return { local: qualified, ns: isAttribute ? '' : (scope.get('') ?? '') };
				const prefix = qualified.slice(0, colon);
				if (prefix === 'xmlns')
					return { local: qualified.slice(colon + 1), ns: 'http://www.w3.org/2000/xmlns/' };
				const ns = scope.get(prefix);
				if (ns === undefined) fail(`undeclared prefix "${prefix}"`);
				return { local: qualified.slice(colon + 1), ns: ns! };
			};
			const parent = stack.at(-1)?.element;
			const element: XmlElement = {
				name,
				...resolve(name, false),
				attributes: raw.map((a) => ({ ...a, ...resolve(a.name, true) })),
				parent,
				depth: stack.length,
				start: at,
				openEnd: pos,
				selfClosing,
				closeStart: pos,
				end: pos,
			};
			rootSeen = true;
			at = pos;
			visitor.open?.(element);
			if (selfClosing) {
				visitor.close?.(element);
			} else {
				stack.push({ element, namespaces: scope });
				namespaces = scope;
			}
		}
	}
	if (stack.length) fail(`unclosed element <${stack.at(-1)!.element.name}>`);
	if (!rootSeen) fail('no root element');
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
	if (!text.includes('&')) return text;
	return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, entity: string) => {
		if (entity[0] !== '#') return ENTITIES[entity]!;
		const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

export function escapeText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttribute(text: string): string {
	return escapeText(text).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** The text inside an element (after it closed), without tags; CDATA sections are read as text. */
export function textContent(text: string, element: XmlElement): string {
	const inner = text.slice(element.openEnd, element.closeStart);
	let out = '';
	let at = 0;
	while (at < inner.length) {
		const lt = inner.indexOf('<', at);
		const chunk = inner.slice(at, lt < 0 ? undefined : lt);
		out += decodeEntities(chunk);
		if (lt < 0) break;
		if (inner.startsWith('<![CDATA[', lt)) {
			const end = inner.indexOf(']]>', lt);
			out += inner.slice(lt + 9, end);
			at = end + 3;
		} else if (inner.startsWith('<!--', lt)) {
			at = inner.indexOf('-->', lt) + 3;
		} else {
			at = inner.indexOf('>', lt) + 1;
		}
	}
	return out;
}

export function attribute(element: XmlElement, ns: string, local: string): XmlAttribute | undefined {
	return element.attributes.find((a) => a.ns === ns && a.local === local);
}

/** Collects non-overlapping edits to a text and applies them all at once. */
export class Splicer {
	private readonly edits: { start: number; end: number; text: string }[] = [];

	constructor(readonly source: string) {}

	get size(): number {
		return this.edits.length;
	}

	replace(start: number, end: number, text: string): void {
		this.edits.push({ start, end, text });
	}

	remove(start: number, end: number): void {
		this.replace(start, end, '');
	}

	/** Remove an element; with `line`, also the whitespace before it back to the previous line break. */
	removeElement(element: XmlElement, line = true): void {
		let start = element.start;
		if (line) {
			let i = start;
			while (i > 0 && (this.source[i - 1] === ' ' || this.source[i - 1] === '\t')) i--;
			if (i > 0 && this.source[i - 1] === '\n') start = i - 1;
		}
		this.remove(start, element.end);
	}

	/** Replace an element's contents (it must have an end tag, or be empty). */
	setText(element: XmlElement, value: string): void {
		if (element.selfClosing) {
			const tagEnd = element.openEnd - 2;
			this.replace(tagEnd, element.openEnd, `>${escapeText(value)}</${element.name}>`);
		} else {
			this.replace(element.openEnd, element.closeStart, escapeText(value));
		}
	}

	setAttribute(attribute: XmlAttribute, value: string): void {
		this.replace(attribute.valueStart, attribute.valueEnd, escapeAttribute(value));
	}

	removeAttribute(attribute: XmlAttribute): void {
		this.remove(attribute.start, attribute.end);
	}

	/** The edited text. Edits inside a removed or replaced range are dropped. */
	apply(): string {
		const sorted = [...this.edits].sort((a, b) => a.start - b.start || b.end - a.end);
		let out = '';
		let at = 0;
		for (const edit of sorted) {
			if (edit.start < at) continue;
			out += this.source.slice(at, edit.start) + edit.text;
			at = edit.end;
		}
		return out + this.source.slice(at);
	}
}
