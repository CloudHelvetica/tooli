import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bytesSource, extract, readZip } from '~/lib/unzip';
import { createZip } from '~/lib/zip';
import {
	cleanDocument,
	DEFAULT_GROUPS,
	formatDate,
	formatDuration,
	formatMinutes,
	GROUPS,
	groupSummaries,
	leftovers,
	openDocument,
	printerName,
	relsName,
	resolveTarget,
	summarise,
	type Finding,
	type Group,
	type OfficeDocument,
} from './logic';

// Fixtures: LibreOffice 24.2 conversions (report.odt, report-libreoffice.docx, budget.ods, deck.odp,
// deck.pptx) and python-docx / openpyxl files, with the parts Word and Excel add (people.xml, an
// attached template, printer settings, absPath, file sharing) and real names in every place they hide.
const fixture = (name: string) =>
	new Uint8Array(readFileSync(new URL(`./testdata/${name}`, import.meta.url)));
const FIXTURES = [
	'report.odt',
	'report-libreoffice.docx',
	'letter.docx',
	'budget.xlsx',
	'budget.ods',
	'deck.pptx',
	'deck.odp',
];
const PERSONAL = [
	'Jane Doe',
	'John Smith',
	'Priya Patel',
	'Tom Müller',
	'Example Ltd',
	'Sam Boss',
	'jane.doe',
	'HP LaserJet',
	'fileserver',
	'ACME',
	'X-42',
	'Offer.dotm',
	'Company report',
	'Alex Example',
	'OneDrive',
];
const ALL = new Set(GROUPS.map((g) => g.id));

interface RawEntry {
	method: number;
	crc: number;
	data: Uint8Array;
	time: number;
}

/** Each entry's compressed bytes, straight from the archive. */
async function rawEntries(bytes: Uint8Array): Promise<Map<string, RawEntry>> {
	const { items } = await readZip(bytesSource(bytes));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const map = new Map<string, RawEntry>();
	for (const item of items) {
		const start =
			item.offset + 30 + view.getUint16(item.offset + 26, true) + view.getUint16(item.offset + 28, true);
		map.set(item.name, {
			method: item.method,
			crc: item.crc,
			data: bytes.subarray(start, start + item.compressedSize),
			time: view.getUint32(item.offset + 10, true),
		});
	}
	return map;
}

async function partText(bytes: Uint8Array, name: string): Promise<string> {
	const { items } = await readZip(bytesSource(bytes));
	const item = items.find((i) => i.name === name);
	if (!item) throw new Error(`no ${name}`);
	return new TextDecoder().decode(await extract(bytesSource(bytes), item));
}

async function allText(bytes: Uint8Array): Promise<string> {
	const { items } = await readZip(bytesSource(bytes));
	let out = '';
	for (const item of items) {
		const data = await extract(bytesSource(bytes), item);
		out +=
			new TextDecoder().decode(data) + new TextDecoder('utf-16le').decode(data.subarray(0, data.length & ~1));
	}
	return out;
}

const has = (findings: Finding[], group: Group, label: string, value: string) =>
	findings.some((f) => f.group === group && f.label === label && f.value === value);

describe('reading what documents reveal', () => {
	it('finds everything in a LibreOffice text document', async () => {
		const doc = await openDocument(fixture('report.odt'));
		expect(doc.format).toBe('odt');
		const f = doc.findings;
		expect(has(f, 'authors', 'Created by', 'Jane Doe')).toBe(true);
		expect(has(f, 'authors', 'Last modified by', 'John Smith')).toBe(true);
		expect(has(f, 'authors', 'Last printed by', 'John Smith')).toBe(true);
		expect(has(f, 'history', 'Created', '2024-03-04 09:15')).toBe(true);
		expect(has(f, 'history', 'Revision number', '23')).toBe(true);
		expect(has(f, 'history', 'Total editing time', '3 hours 13 minutes')).toBe(true);
		expect(has(f, 'custom', 'Client', 'ACME Corporation')).toBe(true);
		expect(has(f, 'custom', 'Project code', 'X-42 Falcon')).toBe(true);
		expect(f.find((x) => x.group === 'locations')?.value).toMatch(
			/^Company report — .*home\/jane\/Templates/,
		);
		expect(has(f, 'printer', 'Printer', 'HP LaserJet 4 (Finance, 2nd floor)')).toBe(true);
		expect(has(f, 'thumbnail', 'Thumbnail', 'thumbnail.png (3 KB image)')).toBe(true);
		expect(has(f, 'reviewers', 'Comment by', 'John Smith')).toBe(true);
		expect(has(f, 'reviewers', 'Tracked change by', 'Jane Doe')).toBe(true);
		expect(has(f, 'review-dates', 'Tracked change', '2024-05-11 14:30')).toBe(true);
		expect(has(f, 'description', 'Keyword', 'confidential')).toBe(true);
		expect(f.some((x) => x.group === 'zip-dates')).toBe(true);
		expect(doc.warnings).toEqual([]);
	});

	it('finds everything in a Word document', async () => {
		const doc = await openDocument(fixture('letter.docx'));
		expect(doc.format).toBe('docx');
		const f = doc.findings;
		expect(has(f, 'authors', 'Author', 'Jane Doe')).toBe(true);
		expect(has(f, 'authors', 'Last modified by', 'John Smith')).toBe(true);
		expect(has(f, 'organisation', 'Company', 'Example Ltd')).toBe(true);
		expect(has(f, 'organisation', 'Manager', 'Sam Boss')).toBe(true);
		expect(has(f, 'history', 'Total editing time', '47 minutes')).toBe(true);
		expect(has(f, 'history', 'Created', '2024-06-01 09:00 UTC')).toBe(true);
		expect(has(f, 'custom', 'Candidate', 'Alex Example')).toBe(true);
		expect(has(f, 'locations', 'Hyperlink base', '\\\\fileserver\\hr\\offers\\')).toBe(true);
		expect(f.find((x) => x.label === 'Attached template')?.value).toMatch(/Templates\\Offer\.dotm$/);
		expect(has(f, 'reviewers', 'Tracked change by', 'John Smith')).toBe(true);
		expect(has(f, 'reviewers', 'Comment by', 'Jane Doe')).toBe(true);
		expect(
			has(
				f,
				'reviewers',
				'Reviewer account',
				'S::jane.doe@example.com::0c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f',
			),
		).toBe(true);
		expect(has(f, 'review-dates', 'Tracked change', '2024-06-02 10:00 UTC')).toBe(true);
		expect(f.some((x) => x.group === 'thumbnail')).toBe(true);
		// Empty properties (python-docx writes <Company/>) are not findings.
		expect(f.filter((x) => x.label === 'Company')).toHaveLength(1);
	});

	it('finds everything in Excel and PowerPoint files', async () => {
		const xlsx = await openDocument(fixture('budget.xlsx'));
		expect(xlsx.format).toBe('xlsx');
		expect(has(xlsx.findings, 'authors', 'Reserved by', 'Jane Doe')).toBe(true);
		expect(
			has(
				xlsx.findings,
				'locations',
				'Saved in folder',
				'C:\\Users\\jane.doe\\OneDrive - Example Ltd\\Finance\\',
			),
		).toBe(true);
		expect(has(xlsx.findings, 'printer', 'Printer settings', 'HP LaserJet 4 (Finance)')).toBe(true);
		expect(
			summarise(xlsx.findings).find((r) => r.value === 'Priya Patel' && r.group === 'reviewers')?.count,
		).toBe(2);

		const pptx = await openDocument(fixture('deck.pptx'));
		expect(pptx.format).toBe('pptx');
		expect(has(pptx.findings, 'reviewers', 'Comment by', 'Tom Müller')).toBe(true);
		expect(has(pptx.findings, 'review-dates', 'Comment', '2024-04-05 11:00')).toBe(true);
		expect(has(pptx.findings, 'thumbnail', 'Thumbnail', 'thumbnail.jpeg (1 KB image)')).toBe(true);

		expect((await openDocument(fixture('budget.ods'))).format).toBe('ods');
		expect((await openDocument(fixture('deck.odp'))).format).toBe('odp');
	});
});

describe('cleaning', () => {
	it.each(FIXTURES)('%s: removes every chosen kind of metadata and nothing else', async (name) => {
		const bytes = fixture(name);
		const doc = await openDocument(bytes);
		const result = await cleanDocument(doc, DEFAULT_GROUPS);
		const after = await openDocument(result.bytes);
		expect(after.format).toBe(doc.format);
		// Only pseudonyms are left in the cleaned groups…
		const remaining = after.findings.filter((f) => DEFAULT_GROUPS.has(f.group));
		expect(remaining.every((f) => f.group === 'reviewers' && /^Author \d+$/.test(f.value))).toBe(true);
		expect(leftovers(after, doc.findings, DEFAULT_GROUPS)).toEqual([]);
		// …and the groups left alone are untouched.
		const kept = (d: OfficeDocument) =>
			d.findings.filter((f) => !DEFAULT_GROUPS.has(f.group)).map((f) => `${f.group}:${f.label}:${f.value}`);
		expect(kept(after)).toEqual(kept(doc));
		expect(result.cleaned.length).toBeGreaterThan(5);
	});

	it.each(FIXTURES)('%s: keeps every other entry byte for byte, in order', async (name) => {
		const bytes = fixture(name);
		const doc = await openDocument(bytes);
		const result = await cleanDocument(doc, ALL);
		const before = await rawEntries(bytes);
		const after = await rawEntries(result.bytes);
		const expectedOrder = [...before.keys()].filter((n) => !result.removedParts.includes(n));
		expect([...after.keys()]).toEqual(expectedOrder);
		for (const [entry, raw] of after) {
			// Every entry's time is reset to 1980-01-01 00:00 (DOS date 0x0021, time 0).
			expect(raw.time).toBe(0x00210000);
			if (result.changedParts.includes(entry)) continue;
			const original = before.get(entry)!;
			expect(raw.method).toBe(original.method);
			expect(raw.crc).toBe(original.crc);
			expect(Buffer.from(raw.data).equals(Buffer.from(original.data))).toBe(true);
		}
		const text = await allText(result.bytes);
		for (const word of PERSONAL) expect(text).not.toContain(word);
	});

	it.each(FIXTURES)('%s: changes nothing at all when nothing is chosen', async (name) => {
		const bytes = fixture(name);
		const result = await cleanDocument(await openDocument(bytes), new Set());
		expect(Buffer.from(result.bytes).equals(Buffer.from(bytes))).toBe(true);
	});

	it('keeps content types and relationships consistent when removing parts', async () => {
		for (const name of ['letter.docx', 'budget.xlsx', 'deck.pptx', 'report-libreoffice.docx']) {
			const result = await cleanDocument(await openDocument(fixture(name)), ALL);
			const { items } = await readZip(bytesSource(result.bytes));
			const names = new Set(items.map((i) => i.name));
			const types = await partText(result.bytes, '[Content_Types].xml');
			for (const [, part] of types.matchAll(/PartName="\/([^"]+)"/g)) expect(names).toContain(part);
			for (const item of items.filter((i) => i.name.endsWith('.rels'))) {
				const source = item.name.replace(/_rels\/([^/]*)\.rels$/, '$1');
				const rels = await partText(result.bytes, item.name);
				for (const match of rels.matchAll(/<Relationship ([^>]*)\/>/g)) {
					if (match[1]!.includes('TargetMode="External"')) continue;
					const target = /Target="([^"]+)"/.exec(match[1]!)![1]!;
					expect(names).toContain(resolveTarget(source, target));
				}
			}
		}
		const xlsx = await cleanDocument(await openDocument(fixture('budget.xlsx')), ALL);
		const sheet = await partText(xlsx.bytes, 'xl/worksheets/sheet1.xml');
		expect(sheet).toContain('<pageSetup paperSize="9" orientation="portrait"/>');
		expect(xlsx.removedParts).toEqual(['xl/printerSettings/printerSettings1.bin']);
		const letter = await cleanDocument(await openDocument(fixture('letter.docx')), ALL);
		expect(letter.removedParts.sort()).toEqual(['docProps/custom.xml', 'docProps/thumbnail.jpeg']);
		expect(await partText(letter.bytes, 'word/settings.xml')).not.toContain('attachedTemplate');
		expect(await partText(letter.bytes, 'word/_rels/settings.xml.rels')).not.toContain('Relationship ');
	});

	it('keeps an OpenDocument valid: mimetype first and stored, manifest without the thumbnail', async () => {
		for (const name of ['report.odt', 'budget.ods', 'deck.odp']) {
			const result = await cleanDocument(await openDocument(fixture(name)), ALL);
			const { items } = await readZip(bytesSource(result.bytes));
			expect(items[0]).toMatchObject({ name: 'mimetype', method: 0 });
			expect(items.some((i) => i.name.startsWith('Thumbnails/'))).toBe(false);
			const manifest = await partText(result.bytes, 'META-INF/manifest.xml');
			expect(manifest).not.toContain('Thumbnails/');
			expect(manifest).toContain('manifest:full-path="content.xml"');
		}
		const odt = await cleanDocument(await openDocument(fixture('report.odt')), ALL);
		const settings = await partText(odt.bytes, 'settings.xml');
		expect(settings).not.toContain('"PrinterName"');
		expect(settings).not.toContain('"PrinterSetup"');
		expect(settings).toContain('"PrinterPaperFromSetup"');
		const meta = await partText(odt.bytes, 'meta.xml');
		expect(meta).toContain('<meta:document-statistic');
		expect(meta).not.toMatch(/initial-creator|editing-cycles|user-defined|meta:template|dc:title/);
	});

	it('gives each reviewer the same pseudonym everywhere', async () => {
		const result = await cleanDocument(await openDocument(fixture('letter.docx')), DEFAULT_GROUPS);
		expect(result.pseudonyms).toEqual([
			['John Smith', 'Author 1'],
			['Jane Doe', 'Author 2'],
		]);
		const comments = await partText(result.bytes, 'word/comments.xml');
		const people = await partText(result.bytes, 'word/people.xml');
		const document = await partText(result.bytes, 'word/document.xml');
		// John Smith's tracked changes come first in the document, so he is Author 1.
		expect(document).toContain('w:author="Author 1"');
		expect(document).not.toContain('w:date=');
		expect(document).not.toContain('dateUtc');
		expect(comments).toMatch(/w:author="Author 2"[^>]*w:initials="A2"[\s\S]*Check the name with HR/);
		expect(comments).toMatch(/w:author="Author 1"[^>]*w:initials="A1"[\s\S]*Approved by finance/);
		expect(people).toContain('w15:author="Author 2"');
		expect(people).not.toContain('presenceInfo');

		const odt = await cleanDocument(await openDocument(fixture('report.odt')), DEFAULT_GROUPS);
		const content = await partText(odt.bytes, 'content.xml');
		expect(content).toContain(
			'<dc:creator>Author 2</dc:creator><dc:date>1970-01-01T00:00:00</dc:date><meta:creator-initials>A2</meta:creator-initials><text:p>Please check',
		);
		expect(content).toContain('<text:p>Please check this figure with Jane.</text:p>');
	});

	it('only anonymises when asked, and removes dates separately', async () => {
		const doc = await openDocument(fixture('report-libreoffice.docx'));
		const result = await cleanDocument(doc, new Set<Group>(['review-dates']));
		const comments = await partText(result.bytes, 'word/comments.xml');
		expect(comments).toContain('w:author="John Smith"');
		expect(comments).not.toContain('w:date=');
		expect(result.pseudonyms).toEqual([]);
		expect(result.changedParts.sort()).toEqual(['word/comments.xml', 'word/document.xml']);
	});

	it('keeps the description and application unless asked', async () => {
		const doc = await openDocument(fixture('report-libreoffice.docx'));
		const defaults = await cleanDocument(doc, DEFAULT_GROUPS);
		const core = await partText(defaults.bytes, 'docProps/core.xml');
		expect(core).toContain('<dc:title>Quarterly report</dc:title>');
		expect(core).not.toContain('dc:creator');
		expect(core).toContain('<dc:language>en-US</dc:language>');
		const everything = await cleanDocument(doc, ALL);
		expect(await partText(everything.bytes, 'docProps/core.xml')).not.toContain('dc:title');
		expect(await partText(everything.bytes, 'docProps/app.xml')).not.toContain('<Application>');
	});
});

// ---------------------------------------------------------------------------------------------
// Small hand-made packages for the parts the fixtures don't have

const enc = (text: string) => new TextEncoder().encode(text);
const OLD = new Date(1980, 0, 1);

function ooxml(main: string, mainType: string, parts: Record<string, string>): Uint8Array {
	const entries = {
		'[Content_Types].xml': `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/${main}" ContentType="${mainType}"/></Types>`,
		'_rels/.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`,
		...parts,
	};
	return createZip(Object.entries(entries).map(([name, data]) => ({ name, data: enc(data), date: OLD })));
}

describe('other parts Office writes', () => {
	it('anonymises Excel threaded comments, persons and the name at the start of notes', async () => {
		const bytes = ooxml(
			'xl/workbook.xml',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
			{
				'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
				'xl/comments1.xml':
					'<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>tc={0A1B}</author><author>Jane Doe</author></authors><commentList><comment ref="A1" authorId="1"><text><r><rPr><b/></rPr><t>Jane Doe:</t></r><r><t xml:space="preserve">\nCheck this.</t></r></text></comment></commentList></comments>',
				'xl/persons/person.xml':
					'<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><person displayName="Jane Doe" id="{1}" userId="jane@example.com" providerId="AD"/></personList>',
				'xl/threadedComments/threadedComment1.xml':
					'<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="A1" dT="2024-01-02T03:04:05.00" personId="{1}" id="{2}"><text>Check this.</text></threadedComment></ThreadedComments>',
			},
		);
		const doc = await openDocument(bytes);
		expect(has(doc.findings, 'reviewers', 'Reviewer account', 'jane@example.com')).toBe(true);
		const result = await cleanDocument(doc, DEFAULT_GROUPS);
		const comments = await partText(result.bytes, 'xl/comments1.xml');
		expect(comments).toContain('<author>Author 2</author>');
		expect(comments).toContain('<t>Author 2:</t>');
		expect(comments).toContain('\nCheck this.');
		expect(await partText(result.bytes, 'xl/persons/person.xml')).toContain(
			'<person displayName="Author 2" id="{1}"/>',
		);
		expect(await partText(result.bytes, 'xl/threadedComments/threadedComment1.xml')).toContain(
			'<threadedComment ref="A1" personId="{1}" id="{2}">',
		);
	});

	it('anonymises modern PowerPoint comment authors and keeps their required attributes', async () => {
		const P188 = 'http://schemas.microsoft.com/office/powerpoint/2018/8/main';
		const bytes = ooxml(
			'ppt/presentation.xml',
			'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
			{
				'ppt/presentation.xml':
					'<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
				'ppt/authors.xml': `<p188:authorLst xmlns:p188="${P188}"><p188:author id="{A}" name="Jane Doe" initials="JD" userId="S::jane@example.com::1" providerId="AD"/></p188:authorLst>`,
				'ppt/comments/modernComment_100_1.xml': `<p188:cmLst xmlns:p188="${P188}"><p188:cm id="{C}" authorId="{A}" created="2024-02-03T04:05:06.789"><p188:replyLst><p188:reply id="{R}" authorId="{A}" created="2024-02-04T00:00:00.000"/></p188:replyLst></p188:cm></p188:cmLst>`,
			},
		);
		const doc = await openDocument(bytes);
		expect(has(doc.findings, 'reviewers', 'Reviewer account', 'S::jane@example.com::1')).toBe(true);
		const result = await cleanDocument(doc, DEFAULT_GROUPS);
		expect(await partText(result.bytes, 'ppt/authors.xml')).toContain(
			'<p188:author id="{A}" name="Author 1" initials="A1" userId="Author 1" providerId="None"/>',
		);
		const comments = await partText(result.bytes, 'ppt/comments/modernComment_100_1.xml');
		expect(comments.match(/created="1970-01-01T00:00:00Z"/g)).toHaveLength(2);
	});

	it('removes Word comment dates kept in commentsExtensible', async () => {
		const bytes = ooxml(
			'word/document.xml',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
			{
				'word/document.xml':
					'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
				'word/commentsExtensible.xml':
					'<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"><w16cex:commentExtensible w16cex:durableId="1" w16cex:dateUtc="2024-01-01T10:00:00Z"/></w16cex:commentsExtensible>',
			},
		);
		const result = await cleanDocument(await openDocument(bytes), DEFAULT_GROUPS);
		expect(await partText(result.bytes, 'word/commentsExtensible.xml')).toContain(
			'<w16cex:commentExtensible w16cex:durableId="1"/>',
		);
	});

	it('warns about signatures', async () => {
		const bytes = ooxml(
			'word/document.xml',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
			{
				'word/document.xml':
					'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
				'_xmlsignatures/sig1.xml': '<Signature/>',
			},
		);
		expect((await openDocument(bytes)).warnings[0]).toMatch(/signature will no longer be valid/);
	});

	it('explains files it cannot clean', async () => {
		await expect(openDocument(enc('hello'))).rejects.toThrow('not a Word, Excel, PowerPoint or OpenDocument');
		await expect(
			openDocument(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
		).rejects.toThrow(/older Office file .* password-protected/);
		const zip = createZip([{ name: 'readme.txt', data: enc('hi') }]);
		await expect(openDocument(zip)).rejects.toThrow('This ZIP file is not');
		const encrypted = createZip([
			{ name: 'mimetype', data: enc('application/vnd.oasis.opendocument.text') },
			{
				name: 'META-INF/manifest.xml',
				data: enc(
					'<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry></manifest:manifest>',
				),
			},
		]);
		await expect(openDocument(encrypted)).rejects.toThrow('protected with a password');
		const broken = ooxml(
			'word/document.xml',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
			{
				'word/document.xml':
					'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
				'word/comments.xml':
					'<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:author="x">',
			},
		);
		await expect(openDocument(broken)).rejects.toThrow('damaged');
	});

	it('leaves parts that are not UTF-8 alone', async () => {
		const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from(enc('<x/>'), (b) => [b, 0]).flat()]);
		const entries = [
			{
				name: '[Content_Types].xml',
				data: enc('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
			},
			{
				name: '_rels/.rels',
				data: enc(
					'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
				),
			},
			{
				name: 'word/document.xml',
				data: enc('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'),
			},
			{ name: 'docProps/core.xml', data: utf16 },
		].map((e) => ({ ...e, date: OLD }));
		const bytes = createZip(entries);
		const doc = await openDocument(bytes);
		expect(doc.findings).toEqual([]);
		const result = await cleanDocument(doc, ALL);
		expect(Buffer.from(result.bytes).equals(Buffer.from(bytes))).toBe(true);
	});
});

describe('helpers', () => {
	it('finds .rels parts and resolves targets', () => {
		expect(relsName('')).toBe('_rels/.rels');
		expect(relsName('word/document.xml')).toBe('word/_rels/document.xml.rels');
		expect(resolveTarget('xl/worksheets/sheet1.xml', '../printerSettings/printerSettings1.bin')).toBe(
			'xl/printerSettings/printerSettings1.bin',
		);
		expect(resolveTarget('', 'docProps/core.xml')).toBe('docProps/core.xml');
		expect(resolveTarget('word/document.xml', '/word/media/image%201.png')).toBe('word/media/image 1.png');
		expect(resolveTarget('word/document.xml', 'comments.xml')).toBe('word/comments.xml');
	});

	it('formats dates and durations', () => {
		expect(formatDate('2024-05-17T16:42:10Z')).toBe('2024-05-17 16:42 UTC');
		expect(formatDate('2024-05-17T16:42:10.123456789')).toBe('2024-05-17 16:42');
		expect(formatDate('2024-05-17')).toBe('2024-05-17');
		expect(formatDate('soon')).toBe('soon');
		expect(formatDuration('PT3H12M')).toBe('3 hours 12 minutes');
		expect(formatDuration('P1DT1M')).toBe('24 hours 1 minute');
		expect(formatDuration('PT45M')).toBe('45 minutes');
		expect(formatMinutes(60)).toBe('1 hour');
		expect(formatMinutes(0)).toBe('0 minutes');
	});

	it('reads the printer name from a DEVMODE', () => {
		const devmode = new Uint8Array(220);
		devmode.set(Array.from('Canon iR-ADV').flatMap((c) => [c.charCodeAt(0), 0]));
		expect(printerName(devmode)).toBe('Canon iR-ADV');
		expect(printerName(new Uint8Array([1, 0, 2, 0, 0, 0]))).toBe('');
	});

	it('groups findings for display, with a limit per group', () => {
		const findings: Finding[] = [
			{ group: 'review-dates', label: 'Comment', value: '2024-01-01', part: 'x' },
			{ group: 'review-dates', label: 'Comment', value: '2024-01-02', part: 'x' },
			{ group: 'review-dates', label: 'Comment', value: '2024-01-03', part: 'x' },
			{ group: 'review-dates', label: 'Comment', value: '2024-01-01', part: 'y' },
			{ group: 'authors', label: 'Author', value: 'B', part: 'y' },
		];
		expect(groupSummaries(findings, 2)).toEqual([
			{ group: 'authors', rows: [{ group: 'authors', label: 'Author', value: 'B', count: 1 }], more: 0 },
			{
				group: 'review-dates',
				rows: [
					{ group: 'review-dates', label: 'Comment', value: '2024-01-01', count: 2 },
					{ group: 'review-dates', label: 'Comment', value: '2024-01-02', count: 1 },
				],
				more: 1,
			},
		]);
	});

	it('merges repeated findings in group order', () => {
		const rows = summarise([
			{ group: 'reviewers', label: 'Comment by', value: 'A', part: 'x' },
			{ group: 'authors', label: 'Author', value: 'B', part: 'y' },
			{ group: 'reviewers', label: 'Comment by', value: 'A', part: 'z' },
		]);
		expect(rows).toEqual([
			{ group: 'authors', label: 'Author', value: 'B', count: 1 },
			{ group: 'reviewers', label: 'Comment by', value: 'A', count: 2 },
		]);
	});
});
