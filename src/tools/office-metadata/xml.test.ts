import { describe, expect, it } from 'vitest';
import {
	attribute,
	decodeEntities,
	escapeAttribute,
	escapeText,
	Splicer,
	textContent,
	walkXml,
	XmlError,
	type XmlElement,
} from './xml';

function elements(text: string): XmlElement[] {
	const list: XmlElement[] = [];
	walkXml(text, { close: (e) => void list.push(e) });
	return list;
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

describe('walkXml', () => {
	const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!-- a comment with <tags> -->
<w:document xmlns:w="${W}" xmlns="urn:default">
  <w:body>
    <w:ins w:id="1" w:author='Jane "JD" Doe' w:date="2024-05-10T10:01:00Z"><w:r><w:t xml:space="preserve">a &lt; b &amp; c</w:t></w:r></w:ins>
    <plain attr="x > y"/>
    <w:p xmlns:w="urn:other"><w:t><![CDATA[<raw>]]> text</w:t></w:p>
  </w:body>
</w:document>`;

	it('reports elements with namespaces, attributes and exact offsets', () => {
		const list = elements(doc);
		expect(list.map((e) => e.name)).toEqual([
			'w:t',
			'w:r',
			'w:ins',
			'plain',
			'w:t',
			'w:p',
			'w:body',
			'w:document',
		]);
		const ins = list.find((e) => e.local === 'ins')!;
		expect(ins.ns).toBe(W);
		expect(ins.depth).toBe(2);
		expect(ins.parent?.local).toBe('body');
		expect(doc.slice(ins.start, ins.end)).toMatch(/^<w:ins [\s\S]*<\/w:ins>$/);
		const author = attribute(ins, W, 'author')!;
		expect(author.value).toBe('Jane "JD" Doe');
		expect(author.quote).toBe("'");
		expect(doc.slice(author.valueStart, author.valueEnd)).toBe('Jane "JD" Doe');
		expect(doc.slice(author.start, author.end)).toBe(` w:author='Jane "JD" Doe'`);
		// Unprefixed elements take the default namespace; unprefixed attributes have none.
		const plain = list.find((e) => e.local === 'plain')!;
		expect(plain.ns).toBe('urn:default');
		expect(plain.attributes[0]).toMatchObject({ ns: '', value: 'x > y' });
		expect(plain.selfClosing).toBe(true);
		// A prefix can be redeclared further down.
		expect(list.find((e) => e.local === 'p')!.ns).toBe('urn:other');
		expect(list.filter((e) => e.local === 't').map((e) => e.ns)).toEqual([W, 'urn:other']);
		expect(attribute(list[0]!, 'http://www.w3.org/XML/1998/namespace', 'space')?.value).toBe('preserve');
	});

	it('reads text content with entities and CDATA', () => {
		const [first, , , , second] = elements(doc);
		expect(textContent(doc, first!)).toBe('a < b & c');
		expect(textContent(doc, second!)).toBe('<raw> text');
		expect(decodeEntities('&#65;&#x42;&quot;&apos;&gt;&unknown;')).toBe(`AB"'>&unknown;`);
	});

	it.each([
		['<a><b></a></b>', 'mismatched end tag'],
		['<a>', 'unclosed element'],
		['<x:a/>', 'undeclared prefix'],
		['<a/><b/>', 'more than one root'],
		['<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>', 'document type declaration'],
		['<a b=c/>', 'unquoted attribute value'],
		['<a b="1"c="2"/>', 'separated by spaces'],
		['<a b="<"/>', '"<" in an attribute value'],
		['', 'no root element'],
	])('refuses %s', (text, message) => {
		expect(() => walkXml(text, {})).toThrow(XmlError);
		expect(() => walkXml(text, {})).toThrow(message);
	});
});

describe('Splicer', () => {
	const text = `<root xmlns:a="urn:a">
	<a:keep>1</a:keep>
	<a:drop>2</a:drop>
	<a:name a:who="Jane">Jane Doe</a:name>
	<a:empty/>
</root>`;
	const find = (local: string) => elements(text).find((e) => e.local === local)!;

	it('leaves the text alone when there are no edits', () => {
		const s = new Splicer(text);
		expect(s.size).toBe(0);
		expect(s.apply()).toBe(text);
	});

	it('removes elements with their line, replaces text and attributes, and escapes', () => {
		const s = new Splicer(text);
		s.removeElement(find('drop'));
		s.setText(find('name'), 'Author <1> & co');
		s.setAttribute(attribute(find('name'), 'urn:a', 'who')!, `"A" & 'B'`);
		s.setText(find('empty'), 'filled');
		expect(s.apply()).toBe(`<root xmlns:a="urn:a">
	<a:keep>1</a:keep>
	<a:name a:who="&quot;A&quot; &amp; &apos;B&apos;">Author &lt;1&gt; &amp; co</a:name>
	<a:empty>filled</a:empty>
</root>`);
		expect(() => walkXml(s.apply(), {})).not.toThrow();
	});

	it('removes attributes and drops edits inside removed ranges', () => {
		const s = new Splicer(text);
		const name = find('name');
		s.removeAttribute(attribute(name, 'urn:a', 'who')!);
		expect(s.apply()).toContain('<a:name>Jane Doe</a:name>');
		s.setText(name, 'inside');
		s.removeElement(name, false);
		expect(s.apply()).not.toContain('a:name');
		expect(s.apply()).not.toContain('inside');
	});

	it('escapes text and attribute values', () => {
		expect(escapeText('<a> & "b"')).toBe('&lt;a&gt; &amp; "b"');
		expect(escapeAttribute(`<"'>`)).toBe('&lt;&quot;&apos;&gt;');
	});
});
