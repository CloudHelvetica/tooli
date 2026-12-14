/**
 * Find and remove the hidden author information in Office documents: Word, Excel and PowerPoint
 * files (Office Open XML) and OpenDocument text, spreadsheets and presentations. Parts are edited in
 * place with ~/lib/zip-edit, so every entry that holds nothing personal is kept byte for byte, and
 * removed parts also leave [Content_Types].xml, relationships and the ODF manifest. No DOM.
 */
import { bytesSource, extract, readZip, type ZipItem } from '~/lib/unzip';
import { editZip } from '~/lib/zip-edit';
import { attribute, Splicer, textContent, walkXml, XmlError, type XmlElement } from './xml';

export type Format = 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp';

export type Group =
	| 'authors'
	| 'organisation'
	| 'history'
	| 'custom'
	| 'locations'
	| 'thumbnail'
	| 'reviewers'
	| 'review-dates'
	| 'printer'
	| 'zip-dates'
	| 'description'
	| 'application';

export interface GroupInfo {
	id: Group;
	label: string;
	/** What it covers, for the options. */
	hint: string;
	/** What cleaning does to it. */
	action: string;
	/** Cleaned unless the user says otherwise. */
	clean: boolean;
}

export const GROUPS: GroupInfo[] = [
	{
		id: 'authors',
		label: 'Author names',
		hint: 'Author, last saved by, last printed by',
		action: 'removed',
		clean: true,
	},
	{
		id: 'organisation',
		label: 'Company and manager',
		hint: 'Often filled in from Office’s own settings',
		action: 'removed',
		clean: true,
	},
	{
		id: 'history',
		label: 'Dates, revision number and editing time',
		hint: 'When it was made, saved and printed, and for how long it was edited',
		action: 'removed',
		clean: true,
	},
	{
		id: 'custom',
		label: 'Custom properties',
		hint: 'Fields added by people or by company systems',
		action: 'removed',
		clean: true,
	},
	{
		id: 'locations',
		label: 'Template and folder locations',
		hint: 'Paths that can show user, server and folder names',
		action: 'removed',
		clean: true,
	},
	{
		id: 'thumbnail',
		label: 'Thumbnail preview',
		hint: 'A picture of the first page',
		action: 'removed',
		clean: true,
	},
	{
		id: 'reviewers',
		label: 'Names of comment and tracked-change authors',
		hint: 'Replaced with Author 1, Author 2…; the comments and changes stay',
		action: 'replaced with Author 1, Author 2…',
		clean: true,
	},
	{
		id: 'review-dates',
		label: 'Dates of comments and tracked changes',
		hint: 'The comments and changes stay',
		action: 'removed',
		clean: true,
	},
	{
		id: 'printer',
		label: 'Printer settings',
		hint: 'The printer’s name and its settings',
		action: 'removed',
		clean: true,
	},
	{
		id: 'zip-dates',
		label: 'Save time in the file structure',
		hint: 'Reset to 1980, as Microsoft Office does',
		action: 'reset to 1980',
		clean: true,
	},
	{
		id: 'description',
		label: 'Title, subject, keywords and description',
		hint: 'Shown in file properties and used by search',
		action: 'removed',
		clean: false,
	},
	{
		id: 'application',
		label: 'Application name and version',
		hint: 'The program that last saved it',
		action: 'removed',
		clean: false,
	},
];

export const DEFAULT_GROUPS: ReadonlySet<Group> = new Set(GROUPS.filter((g) => g.clean).map((g) => g.id));

export interface Finding {
	group: Group;
	label: string;
	value: string;
	/** The entry it was found in. */
	part: string;
}

export interface OfficeDocument {
	format: Format;
	bytes: Uint8Array;
	items: ZipItem[];
	findings: Finding[];
	/** Things to know, such as signatures that cleaning breaks. */
	warnings: string[];
	/** Decoded XML parts, cached between cleanings. */
	texts: Map<string, string | null>;
}

export interface Cleaned {
	bytes: Uint8Array;
	/** The findings that were removed or replaced. */
	cleaned: Finding[];
	removedParts: string[];
	changedParts: string[];
	/** Reviewers' names and the pseudonyms that replaced them. */
	pseudonyms: [real: string, pseudonym: string][];
}

export class OfficeError extends Error {}

export const EXTENSIONS: Record<Format, string> = {
	docx: 'Word document',
	xlsx: 'Excel workbook',
	pptx: 'PowerPoint presentation',
	odt: 'OpenDocument text',
	ods: 'OpenDocument spreadsheet',
	odp: 'OpenDocument presentation',
};

// ---------------------------------------------------------------------------------------------
// Namespaces and relationship types

const NS = {
	cp: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
	dc: 'http://purl.org/dc/elements/1.1/',
	dcterms: 'http://purl.org/dc/terms/',
	ep: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
	custom: 'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties',
	rels: 'http://schemas.openxmlformats.org/package/2006/relationships',
	types: 'http://schemas.openxmlformats.org/package/2006/content-types',
	r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
	w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
	w15: 'http://schemas.microsoft.com/office/word/2012/wordml',
	sml: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
	x15ac: 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac',
	threaded: 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments',
	mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
	pml: 'http://schemas.openxmlformats.org/presentationml/2006/main',
	p188: 'http://schemas.microsoft.com/office/powerpoint/2018/8/main',
	office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
	meta: 'urn:oasis:names:tc:opendocument:xmlns:meta:1.0',
	config: 'urn:oasis:names:tc:opendocument:xmlns:config:1.0',
	manifest: 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0',
	loext: 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0',
	xlink: 'http://www.w3.org/1999/xlink',
} as const;

/** Relationship types end the same in the strict and transitional schemas; LibreOffice also lowercases "officedocument". */
const isRel = (type: string, suffix: string) => type.toLowerCase().endsWith(suffix.toLowerCase());

const is = (element: XmlElement, ns: string, local: string) => element.ns === ns && element.local === local;

/** Fixed time used for dates that must stay (ODF change and comment dates), as LibreOffice does. */
const EPOCH_ODF = '1970-01-01T00:00:00';
const EPOCH_OOXML = '1970-01-01T00:00:00Z';
/** ZIP entry time after cleaning: the earliest a ZIP can hold, as Microsoft Office writes. */
export const ZIP_EPOCH = new Date(1980, 0, 1, 0, 0, 0);

// ---------------------------------------------------------------------------------------------
// Opening

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/** Largest part this tool reads (uncompressed). */
const PART_LIMIT = 256 * 1024 * 1024;

async function readText(doc: OfficeDocument, name: string): Promise<string | null> {
	if (doc.texts.has(name)) return doc.texts.get(name)!;
	const item = doc.items.find((i) => i.name === name);
	let text: string | null = null;
	if (item && !item.directory && item.size <= PART_LIMIT) {
		const bytes = await extract(bytesSource(doc.bytes), item);
		// A BOM for UTF-16, or bytes that are not UTF-8: leave the part alone rather than risk it.
		if (!(bytes[0] === 0xff && bytes[1] === 0xfe) && !(bytes[0] === 0xfe && bytes[1] === 0xff)) {
			try {
				text = utf8.decode(bytes);
			} catch {
				text = null;
			}
		}
	}
	doc.texts.set(name, text);
	return text;
}

function sniffFormat(head: Uint8Array): void {
	if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
		throw new OfficeError(
			'This is an older Office file (.doc, .xls or .ppt) or a password-protected document. Open it, save it as .docx, .xlsx or .pptx without a password, and try again.',
		);
	}
	if (!(head[0] === 0x50 && head[1] === 0x4b)) {
		throw new OfficeError('This is not a Word, Excel, PowerPoint or OpenDocument file.');
	}
}

/** Read a document and list what it reveals. */
export async function openDocument(bytes: Uint8Array): Promise<OfficeDocument> {
	sniffFormat(bytes);
	let items: ZipItem[];
	try {
		const archive = await readZip(bytesSource(bytes));
		if (archive.zip64) throw new OfficeError('This file is too large for this tool (it uses ZIP64).');
		items = archive.items;
	} catch (err) {
		if (err instanceof OfficeError) throw err;
		throw new OfficeError('This file is damaged: it is not a readable ZIP archive.');
	}
	const doc: OfficeDocument = { format: 'docx', bytes, items, findings: [], warnings: [], texts: new Map() };
	const names = new Set(items.map((i) => i.name));
	if (names.has('mimetype')) {
		const mimetype = (await readText(doc, 'mimetype'))?.trim() ?? '';
		const kind = /^application\/vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)(-template)?$/.exec(
			mimetype,
		);
		if (!kind) throw new OfficeError('This OpenDocument file is not text, a spreadsheet or a presentation.');
		doc.format = kind[1] === 'text' ? 'odt' : kind[1] === 'spreadsheet' ? 'ods' : 'odp';
		const manifest = (await readText(doc, 'META-INF/manifest.xml')) ?? '';
		if (manifest.includes('encryption-data')) {
			throw new OfficeError(
				'This document is protected with a password. Open it, remove the password, save it, and try again.',
			);
		}
		if (names.has('META-INF/documentsignatures.xml')) {
			doc.warnings.push(
				'This document is digitally signed. Cleaning it changes it, so the signature will no longer be valid.',
			);
		}
	} else if (names.has('[Content_Types].xml')) {
		doc.format = await ooxmlFormat(doc);
		if (items.some((i) => i.name.startsWith('_xmlsignatures/'))) {
			doc.warnings.push(
				'This document is digitally signed. Cleaning it changes it, so the signature will no longer be valid.',
			);
		}
	} else {
		throw new OfficeError('This ZIP file is not a Word, Excel, PowerPoint or OpenDocument file.');
	}
	if (items.some((i) => i.encryption !== 'none')) throw new OfficeError('Parts of this file are encrypted.');
	doc.findings = (await scan(doc)).findings;
	return doc;
}

async function ooxmlFormat(doc: OfficeDocument): Promise<Format> {
	const main = await mainPart(doc);
	const types = (await readText(doc, '[Content_Types].xml')) ?? '';
	const override = new RegExp(`PartName="/${escapeRegExp(main ?? '')}"\\s+ContentType="([^"]+)"`, 'i').exec(
		types,
	);
	const type = override?.[1] ?? '';
	if (/wordprocessingml|ms-word/.test(type) || main?.startsWith('word/')) return 'docx';
	if (/spreadsheetml|ms-excel/.test(type) || main?.startsWith('xl/')) return 'xlsx';
	if (/presentationml|ms-powerpoint/.test(type) || main?.startsWith('ppt/')) return 'pptx';
	throw new OfficeError('This Office file is not a Word, Excel or PowerPoint document.');
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function mainPart(doc: OfficeDocument): Promise<string | undefined> {
	const rels = await relationships(doc, '');
	return rels.find((r) => isRel(r.type, '/officeDocument') && !r.external)?.target;
}

// ---------------------------------------------------------------------------------------------
// Relationships

interface Relationship {
	id: string;
	type: string;
	/** Resolved part name, or the raw target for external ones. */
	target: string;
	external: boolean;
	element: XmlElement;
}

/** The .rels part that belongs to a part ("" for the package). */
export function relsName(part: string): string {
	const slash = part.lastIndexOf('/');
	return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

/** Resolve a relationship target against its source part, as a ZIP entry name. */
export function resolveTarget(source: string, target: string): string {
	let path = target.split('#')[0]!;
	try {
		path = decodeURIComponent(path);
	} catch {
		/* keep it as written */
	}
	const base = path.startsWith('/') ? [] : source.split('/').slice(0, -1);
	for (const segment of path.split('/')) {
		if (segment === '..') base.pop();
		else if (segment !== '.' && segment !== '') base.push(segment);
	}
	return base.join('/');
}

async function relationships(doc: OfficeDocument, source: string): Promise<Relationship[]> {
	const text = await readText(doc, relsName(source));
	if (!text) return [];
	const list: Relationship[] = [];
	walkXml(text, {
		close(element) {
			if (!is(element, NS.rels, 'Relationship')) return;
			const get = (name: string) => element.attributes.find((a) => a.name === name)?.value ?? '';
			const external = get('TargetMode') === 'External';
			const target = get('Target');
			list.push({
				id: get('Id'),
				type: get('Type'),
				target: external ? target : resolveTarget(source, target),
				external,
				element,
			});
		},
	});
	return list;
}

// ---------------------------------------------------------------------------------------------
// Scanning and cleaning share one pass: findings always, edits for the chosen groups

class Pseudonyms {
	private readonly numbers = new Map<string, number>();

	number(name: string): number {
		const key = name.trim();
		let n = this.numbers.get(key);
		if (n === undefined) {
			n = this.numbers.size + 1;
			this.numbers.set(key, n);
		}
		return n;
	}

	name(real: string): string {
		return real.trim() ? `Author ${this.number(real)}` : real;
	}

	initials(real: string): string {
		return real.trim() ? `A${this.number(real)}` : '';
	}

	/** Each real name with the name that replaced it, in order. */
	list(): [real: string, pseudonym: string][] {
		return [...this.numbers].map(([real, n]) => [real, `Author ${n}`]);
	}

	/** Whether a value is one of ours (so a second cleaning finds nothing new). */
	static isPseudonym(value: string): boolean {
		return /^(Author \d+|A\d+)$/.test(value);
	}
}

interface Pass {
	doc: OfficeDocument;
	groups: ReadonlySet<Group>;
	findings: Finding[];
	splicers: Map<string, Splicer>;
	remove: Set<string>;
	pseudonyms: Pseudonyms;
}

function found(pass: Pass, group: Group, label: string, value: string, part: string): boolean {
	const clean = value.trim();
	if (!clean) return false;
	pass.findings.push({ group, label, value: clean, part });
	return pass.groups.has(group);
}

async function splicer(pass: Pass, part: string): Promise<Splicer | undefined> {
	let s = pass.splicers.get(part);
	if (!s) {
		const text = await readText(pass.doc, part);
		if (text === null) return undefined;
		s = new Splicer(text);
		pass.splicers.set(part, s);
	}
	return s;
}

/** Collect closed elements of a (small) part. */
function elementsOf(text: string): XmlElement[] {
	const list: XmlElement[] = [];
	walkXml(text, { close: (element) => void list.push(element) });
	return list;
}

async function scan(doc: OfficeDocument, groups: ReadonlySet<Group> = new Set()) {
	const pass: Pass = {
		doc,
		groups,
		findings: [],
		splicers: new Map(),
		remove: new Set(),
		pseudonyms: new Pseudonyms(),
	};
	try {
		if (doc.format === 'odt' || doc.format === 'ods' || doc.format === 'odp') await scanOdf(pass);
		else await scanOoxml(pass);
	} catch (err) {
		if (err instanceof XmlError) throw new OfficeError(`This file is damaged: ${err.message}`);
		throw err;
	}
	scanZipDates(pass);
	return pass;
}

function scanZipDates(pass: Pass): void {
	const dates = pass.doc.items
		.map((i) => i.modified?.getTime() ?? 0)
		.filter((t) => t > ZIP_EPOCH.getTime() + 86_400_000);
	if (dates.length) found(pass, 'zip-dates', 'Saved', formatLocal(new Date(Math.max(...dates))), '');
}

/** Clean a document: the chosen groups are removed or anonymised; everything else is kept as it is. */
export async function cleanDocument(doc: OfficeDocument, groups: ReadonlySet<Group>): Promise<Cleaned> {
	const pass = await scan(doc, groups);
	const replace = new Map<string, Uint8Array>();
	for (const [part, s] of pass.splicers) {
		if (s.size && !pass.remove.has(part)) replace.set(part, encoder.encode(s.apply()));
	}
	const bytes = await editZip(doc.bytes, {
		replace,
		remove: pass.remove,
		date:
			groups.has('zip-dates') && pass.findings.some((f) => f.group === 'zip-dates') ? ZIP_EPOCH : undefined,
	});
	return {
		bytes,
		cleaned: pass.findings.filter((f) => groups.has(f.group)),
		removedParts: [...pass.remove],
		changedParts: [...replace.keys()],
		pseudonyms: groups.has('reviewers') ? pass.pseudonyms.list() : [],
	};
}

// ---------------------------------------------------------------------------------------------
// Office Open XML

const CORE: Record<string, [Group, string]> = {
	[`${NS.dc} creator`]: ['authors', 'Author'],
	[`${NS.cp} lastModifiedBy`]: ['authors', 'Last modified by'],
	[`${NS.dcterms} created`]: ['history', 'Created'],
	[`${NS.dcterms} modified`]: ['history', 'Modified'],
	[`${NS.cp} lastPrinted`]: ['history', 'Last printed'],
	[`${NS.cp} revision`]: ['history', 'Revision number'],
	[`${NS.cp} version`]: ['history', 'Version'],
	[`${NS.dc} title`]: ['description', 'Title'],
	[`${NS.dc} subject`]: ['description', 'Subject'],
	[`${NS.cp} keywords`]: ['description', 'Keywords'],
	[`${NS.dc} description`]: ['description', 'Comments'],
	[`${NS.cp} category`]: ['description', 'Category'],
	[`${NS.cp} contentStatus`]: ['description', 'Status'],
	[`${NS.dc} identifier`]: ['description', 'Identifier'],
};

const APP: Record<string, [Group, string]> = {
	Company: ['organisation', 'Company'],
	Manager: ['organisation', 'Manager'],
	Template: ['locations', 'Template'],
	HyperlinkBase: ['locations', 'Hyperlink base'],
	TotalTime: ['history', 'Total editing time'],
	Application: ['application', 'Application'],
	AppVersion: ['application', 'Application version'],
};

async function scanOoxml(pass: Pass): Promise<void> {
	const { doc } = pass;
	const packageRels = await relationships(doc, '');
	for (const rel of packageRels) {
		if (rel.external) continue;
		if (isRel(rel.type, '/metadata/core-properties')) await scanCore(pass, rel.target);
		else if (isRel(rel.type, '/extended-properties')) await scanApp(pass, rel.target);
		else if (isRel(rel.type, '/custom-properties')) await scanCustom(pass, rel);
		else if (isRel(rel.type, '/metadata/thumbnail')) await scanThumbnail(pass, rel);
	}
	const main = packageRels.find((r) => isRel(r.type, '/officeDocument') && !r.external)?.target ?? '';
	const dir = main.slice(0, main.lastIndexOf('/') + 1);
	const xmlParts = doc.items
		.filter((i) => i.name.startsWith(dir) && i.name.endsWith('.xml'))
		.map((i) => i.name);
	if (doc.format === 'docx') {
		for (const part of xmlParts) await scanWordPart(pass, part);
	} else if (doc.format === 'xlsx') {
		const wanted =
			/^(workbook\.xml|comments[^/]*\.xml|comments\/.+|persons\/.+|threadedComments\/.+|revisions\/.+|usernames\.xml)$/;
		for (const part of xmlParts) if (wanted.test(part.slice(dir.length))) await scanExcelPart(pass, part);
	} else {
		const wanted = /^(commentAuthors\.xml|authors\.xml|comments\/.+)$/;
		for (const part of xmlParts)
			if (wanted.test(part.slice(dir.length))) await scanPowerPointPart(pass, part);
	}
	await scanPrinterSettings(pass);
}

async function scanCore(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text) return;
	for (const element of elementsOf(text)) {
		if (element.depth !== 1) continue;
		const known = CORE[`${element.ns} ${element.local}`];
		if (!known) continue;
		const value = textContent(text, element);
		const shown = known[0] === 'history' && element.local !== 'revision' ? formatDate(value) : value;
		if (found(pass, known[0], known[1], shown, part)) (await splicer(pass, part))?.removeElement(element);
	}
}

async function scanApp(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text) return;
	for (const element of elementsOf(text)) {
		if (element.depth !== 1 || element.ns !== NS.ep) continue;
		const known = APP[element.local];
		if (!known) continue;
		let value = textContent(text, element);
		if (element.local === 'TotalTime') {
			if (value.trim() === '0') continue;
			value = formatMinutes(Number(value));
		}
		if (found(pass, known[0], known[1], value, part)) (await splicer(pass, part))?.removeElement(element);
	}
}

async function scanCustom(pass: Pass, rel: Relationship): Promise<void> {
	const text = await readText(pass.doc, rel.target);
	if (text === null) return;
	let any = false;
	for (const element of elementsOf(text)) {
		if (!is(element, NS.custom, 'property')) continue;
		const name = element.attributes.find((a) => a.name === 'name')?.value ?? 'Property';
		any = found(pass, 'custom', name, textContent(text, element) || '(empty)', rel.target) || any;
	}
	if (any) await removeOoxmlPart(pass, rel.target, '', rel);
}

async function scanThumbnail(pass: Pass, rel: Relationship): Promise<void> {
	const item = pass.doc.items.find((i) => i.name === rel.target);
	if (!item) return;
	const value = `${rel.target.split('/').pop()} (${Math.max(1, Math.round(item.size / 1024))} KB image)`;
	if (found(pass, 'thumbnail', 'Thumbnail', value, rel.target))
		await removeOoxmlPart(pass, rel.target, '', rel);
}

/** Leave a part out: drop it, the relationship to it and its content type override. */
async function removeOoxmlPart(pass: Pass, part: string, source: string, rel: Relationship): Promise<void> {
	pass.remove.add(part);
	const ownRels = relsName(part);
	if (pass.doc.items.some((i) => i.name === ownRels)) pass.remove.add(ownRels);
	(await splicer(pass, relsName(source)))?.removeElement(rel.element);
	const types = await readText(pass.doc, '[Content_Types].xml');
	if (!types) return;
	for (const element of elementsOf(types)) {
		if (!is(element, NS.types, 'Override')) continue;
		const name = element.attributes.find((a) => a.name === 'PartName')?.value ?? '';
		if (resolveTarget('', name).toLowerCase() === part.toLowerCase()) {
			(await splicer(pass, '[Content_Types].xml'))?.removeElement(element);
		}
	}
}

/** Word: comment and tracked-change authors (w:author on any element), their dates, people.xml and the attached template. */
async function scanWordPart(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text || !/author|dateUtc|attachedTemplate/.test(text)) return;
	const edits: (() => Promise<void>)[] = [];
	const edit = (fn: (s: Splicer) => void) => edits.push(async () => fn((await splicer(pass, part))!));
	walkXml(text, {
		open(element) {
			const author = attribute(element, NS.w, 'author');
			if (author) {
				const label = element.local === 'comment' ? 'Comment by' : 'Tracked change by';
				if (found(pass, 'reviewers', label, author.value, part)) {
					const pseudonym = pass.pseudonyms.name(author.value);
					const initials = attribute(element, NS.w, 'initials');
					const number = pass.pseudonyms.initials(author.value);
					edit((s) => {
						s.setAttribute(author, pseudonym);
						if (initials) s.setAttribute(initials, number);
					});
				}
				const date = attribute(element, NS.w, 'date');
				if (date && found(pass, 'review-dates', label.replace(' by', ''), formatDate(date.value), part)) {
					edit((s) => s.removeAttribute(date));
				}
			}
			for (const utc of element.attributes.filter((a) => a.local === 'dateUtc')) {
				if (pass.groups.has('review-dates')) edit((s) => s.removeAttribute(utc));
			}
			if (is(element, NS.w15, 'person')) {
				const name = attribute(element, NS.w15, 'author');
				if (name && found(pass, 'reviewers', 'Reviewer', name.value, part)) {
					const pseudonym = pass.pseudonyms.name(name.value);
					edit((s) => s.setAttribute(name, pseudonym));
				}
			}
		},
		close(element) {
			if (is(element, NS.w15, 'presenceInfo')) {
				const user = attribute(element, NS.w15, 'userId')?.value ?? '';
				if (found(pass, 'reviewers', 'Reviewer account', user, part))
					edit((s) => s.removeElement(element, false));
			}
			if (is(element, NS.w, 'attachedTemplate')) {
				const id = attribute(element, NS.r, 'id')?.value;
				edits.push(async () => {
					const rel = (await relationships(pass.doc, part)).find((r) => r.id === id);
					const value = rel?.target ?? 'Attached template';
					if (found(pass, 'locations', 'Attached template', value, part)) {
						(await splicer(pass, part))!.removeElement(element, false);
						if (rel) (await splicer(pass, relsName(part)))?.removeElement(rel.element);
					}
				});
			}
		},
	});
	for (const fn of edits) await fn();
}

/** Excel: comment authors (and the name Excel puts at the start of each comment), persons, file sharing and the saved folder. */
async function scanExcelPart(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text) return;
	const edits: (() => Promise<void>)[] = [];
	const edit = (fn: (s: Splicer) => void) => edits.push(async () => fn((await splicer(pass, part))!));
	const authors: string[] = [];
	walkXml(text, {
		open(element) {
			if (is(element, NS.sml, 'fileSharing')) {
				const user =
					attribute(element, NS.sml, 'userName') ?? element.attributes.find((a) => a.name === 'userName');
				if (user && found(pass, 'authors', 'Reserved by', user.value, part))
					edit((s) => s.removeAttribute(user));
			}
			if (element.ns === NS.threaded && element.local === 'person') {
				const get = (name: string) => element.attributes.find((a) => a.name === name);
				const display = get('displayName');
				if (display && found(pass, 'reviewers', 'Comment by', display.value, part)) {
					const pseudonym = pass.pseudonyms.name(display.value);
					edit((s) => s.setAttribute(display, pseudonym));
				}
				const user = get('userId');
				const provider = get('providerId');
				if (user && found(pass, 'reviewers', 'Reviewer account', user.value, part)) {
					edit((s) => {
						s.removeAttribute(user);
						if (provider) s.removeAttribute(provider);
					});
				}
			}
			if (element.ns === NS.threaded && element.local === 'threadedComment') {
				const date = element.attributes.find((a) => a.name === 'dT');
				if (date && found(pass, 'review-dates', 'Comment', formatDate(date.value), part)) {
					edit((s) => s.removeAttribute(date));
				}
			}
			if (element.ns === NS.sml && (element.local === 'header' || element.local === 'userInfo')) {
				const user = element.attributes.find(
					(a) => a.name === (element.local === 'header' ? 'userName' : 'name'),
				);
				if (user && found(pass, 'reviewers', 'Tracked change by', user.value, part)) {
					const pseudonym = pass.pseudonyms.name(user.value);
					edit((s) => s.setAttribute(user, pseudonym));
				}
			}
		},
		close(element) {
			if (is(element, NS.sml, 'author') && element.parent && is(element.parent, NS.sml, 'authors')) {
				const name = textContent(text, element);
				authors.push(name);
				if (found(pass, 'reviewers', 'Comment by', name, part)) {
					const pseudonym = pass.pseudonyms.name(name);
					edit((s) => s.setText(element, pseudonym));
				}
			}
			// Excel starts each note with "Name:" in bold.
			if (is(element, NS.sml, 't') && pass.groups.has('reviewers')) {
				const value = textContent(text, element);
				const match = /^(.+?):(\s*)$/s.exec(value);
				if (match && authors.includes(match[1]!)) {
					const pseudonym = pass.pseudonyms.name(match[1]!);
					edit((s) => s.setText(element, `${pseudonym}:${match[2]}`));
				}
			}
			if (is(element, NS.x15ac, 'absPath')) {
				const url = element.attributes.find((a) => a.name === 'url')?.value ?? '';
				if (found(pass, 'locations', 'Saved in folder', url, part)) {
					let target = element;
					for (let up = element.parent; up; up = up.parent) {
						if (is(up, NS.mc, 'AlternateContent')) {
							target = up;
							break;
						}
					}
					edit((s) => s.removeElement(target, false));
				}
			}
		},
	});
	for (const fn of edits) await fn();
}

/** PowerPoint: comment authors (classic and modern) and comment dates. */
async function scanPowerPointPart(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text) return;
	const edits: (() => Promise<void>)[] = [];
	const edit = (fn: (s: Splicer) => void) => edits.push(async () => fn((await splicer(pass, part))!));
	walkXml(text, {
		open(element) {
			const get = (name: string) => element.attributes.find((a) => a.name === name);
			if (is(element, NS.pml, 'cmAuthor') || is(element, NS.p188, 'author')) {
				const name = get('name');
				const user = get('userId');
				if (name && user && user.value !== name.value)
					found(pass, 'reviewers', 'Reviewer account', user.value, part);
				if (name && found(pass, 'reviewers', 'Comment by', name.value, part)) {
					const pseudonym = pass.pseudonyms.name(name.value);
					const initials = get('initials');
					const number = pass.pseudonyms.initials(name.value);
					const provider = get('providerId');
					edit((s) => {
						s.setAttribute(name, pseudonym);
						if (initials) s.setAttribute(initials, number);
						// Modern comment authors require these attributes: use PowerPoint's values for a local user.
						if (user) s.setAttribute(user, pseudonym);
						if (provider) s.setAttribute(provider, 'None');
					});
				}
			}
			if (is(element, NS.pml, 'cm')) {
				const date = get('dt');
				if (date && found(pass, 'review-dates', 'Comment', formatDate(date.value), part)) {
					edit((s) => s.removeAttribute(date));
				}
			}
			if (element.ns === NS.p188 && (element.local === 'cm' || element.local === 'reply')) {
				const date = get('created');
				if (date && found(pass, 'review-dates', 'Comment', formatDate(date.value), part)) {
					edit((s) => s.setAttribute(date, EPOCH_OOXML));
				}
			}
		},
	});
	for (const fn of edits) await fn();
}

/** The device name at the start of a Windows DEVMODE structure (printerSettings*.bin). */
export function printerName(devmode: Uint8Array): string {
	let name = '';
	for (let i = 0; i + 1 < Math.min(devmode.length, 64); i += 2) {
		const code = devmode[i]! | (devmode[i + 1]! << 8);
		if (code === 0) break;
		name += String.fromCharCode(code);
	}
	return /^[\x20-\x7e -￿]+$/.test(name) ? name : '';
}

async function scanPrinterSettings(pass: Pass): Promise<void> {
	const { doc } = pass;
	for (const item of doc.items) {
		const match = /^(.*)_rels\/([^/]+)\.rels$/.exec(item.name);
		if (!match) continue;
		const source = `${match[1]}${match[2]}`;
		const rels = await relationships(doc, source);
		for (const rel of rels) {
			if (rel.external || !isRel(rel.type, '/printerSettings')) continue;
			const target = doc.items.find((i) => i.name === rel.target);
			if (!target) continue;
			const name = target.size < 1 << 20 ? printerName(await extract(bytesSource(doc.bytes), target)) : '';
			if (!found(pass, 'printer', 'Printer settings', name || rel.target.split('/').pop()!, rel.target))
				continue;
			await removeOoxmlPart(pass, rel.target, source, rel);
			// Drop references to the relationship, such as <pageSetup r:id="…"/> in a worksheet.
			const text = await readText(doc, source);
			if (!text) continue;
			const refs: { element: XmlElement; index: number }[] = [];
			walkXml(text, {
				open(element) {
					element.attributes.forEach((a, index) => {
						if (a.ns === NS.r && a.value === rel.id) refs.push({ element, index });
					});
				},
			});
			const s = await splicer(pass, source);
			for (const { element, index } of refs) s?.removeAttribute(element.attributes[index]!);
		}
	}
}

// ---------------------------------------------------------------------------------------------
// OpenDocument

const ODF_META: Record<string, [Group, string]> = {
	[`${NS.meta} initial-creator`]: ['authors', 'Created by'],
	[`${NS.dc} creator`]: ['authors', 'Last modified by'],
	[`${NS.meta} printed-by`]: ['authors', 'Last printed by'],
	[`${NS.meta} creation-date`]: ['history', 'Created'],
	[`${NS.dc} date`]: ['history', 'Modified'],
	[`${NS.meta} print-date`]: ['history', 'Last printed'],
	[`${NS.meta} editing-cycles`]: ['history', 'Revision number'],
	[`${NS.meta} editing-duration`]: ['history', 'Total editing time'],
	[`${NS.meta} generator`]: ['application', 'Application'],
	[`${NS.dc} title`]: ['description', 'Title'],
	[`${NS.dc} subject`]: ['description', 'Subject'],
	[`${NS.dc} description`]: ['description', 'Comments'],
	[`${NS.meta} keyword`]: ['description', 'Keyword'],
};

async function scanOdf(pass: Pass): Promise<void> {
	const { doc } = pass;
	const meta = await readText(doc, 'meta.xml');
	if (meta) {
		for (const element of elementsOf(meta)) {
			if (!element.parent || !is(element.parent, NS.office, 'meta')) continue;
			const s = () => splicer(pass, 'meta.xml');
			if (is(element, NS.meta, 'template')) {
				const get = (local: string) => attribute(element, NS.xlink, local)?.value ?? '';
				const value = [get('title'), get('href')].filter(Boolean).join(' — ');
				if (found(pass, 'locations', 'Template', value, 'meta.xml')) (await s())?.removeElement(element);
				continue;
			}
			if (is(element, NS.meta, 'user-defined')) {
				const name = attribute(element, NS.meta, 'name')?.value ?? 'Property';
				if (found(pass, 'custom', name, textContent(meta, element) || '(empty)', 'meta.xml')) {
					(await s())?.removeElement(element);
				}
				continue;
			}
			const known = ODF_META[`${element.ns} ${element.local}`];
			if (!known) continue;
			let value = textContent(meta, element);
			if (element.local === 'editing-duration') value = formatDuration(value);
			else if (known[0] === 'history' && element.local !== 'editing-cycles') value = formatDate(value);
			if (found(pass, known[0], known[1], value, 'meta.xml')) (await s())?.removeElement(element);
		}
	}

	const settings = await readText(doc, 'settings.xml');
	if (settings) {
		for (const element of elementsOf(settings)) {
			if (!is(element, NS.config, 'config-item')) continue;
			const name = attribute(element, NS.config, 'name')?.value;
			if (name !== 'PrinterName' && name !== 'PrinterSetup') continue;
			const value = textContent(settings, element).trim();
			const shown =
				name === 'PrinterName'
					? value
					: value && `Printer setup data (${Math.round((value.length * 3) / 4)} bytes)`;
			if (
				found(pass, 'printer', name === 'PrinterName' ? 'Printer' : 'Printer setup', shown, 'settings.xml')
			) {
				(await splicer(pass, 'settings.xml'))?.removeElement(element, false);
			}
		}
	}

	for (const part of ['content.xml', 'styles.xml']) await scanOdfReviews(pass, part);

	const thumbnails = doc.items.filter((i) => i.name.startsWith('Thumbnails/'));
	const image = thumbnails.find((i) => !i.directory);
	if (image) {
		const value = `${image.name.split('/').pop()} (${Math.max(1, Math.round(image.size / 1024))} KB image)`;
		if (found(pass, 'thumbnail', 'Thumbnail', value, image.name)) {
			for (const item of thumbnails) pass.remove.add(item.name);
			const manifest = await readText(doc, 'META-INF/manifest.xml');
			if (manifest) {
				for (const element of elementsOf(manifest)) {
					const path = attribute(element, NS.manifest, 'full-path')?.value ?? '';
					if (is(element, NS.manifest, 'file-entry') && path.startsWith('Thumbnails/')) {
						(await splicer(pass, 'META-INF/manifest.xml'))?.removeElement(element);
					}
				}
			}
		}
	}
}

/** Comment (annotation) and tracked-change authors, initials and dates in content.xml and styles.xml. */
async function scanOdfReviews(pass: Pass, part: string): Promise<void> {
	const text = await readText(pass.doc, part);
	if (!text || !text.includes(NS.dc)) return;
	const edits: (() => Promise<void>)[] = [];
	const edit = (fn: (s: Splicer) => void) => edits.push(async () => fn((await splicer(pass, part))!));
	/** The author of each annotation or change, for numbering its initials. */
	const creators = new Map<XmlElement, string>();
	walkXml(text, {
		close(element) {
			const owner = element.parent;
			if (!owner) return;
			const kind =
				owner.local === 'change-info'
					? 'Tracked change'
					: owner.local === 'annotation'
						? 'Comment'
						: undefined;
			if (!kind) return;
			if (is(element, NS.dc, 'creator')) {
				const name = textContent(text, element);
				creators.set(owner, name);
				if (found(pass, 'reviewers', `${kind} by`, name, part)) {
					const pseudonym = pass.pseudonyms.name(name);
					edit((s) => s.setText(element, pseudonym));
				}
			} else if (is(element, NS.dc, 'date')) {
				const value = textContent(text, element);
				if (value !== EPOCH_ODF && found(pass, 'review-dates', kind, formatDate(value), part)) {
					edit((s) => s.setText(element, EPOCH_ODF));
				}
			} else if (element.local === 'creator-initials' || element.local === 'sender-initials') {
				if (pass.groups.has('reviewers')) {
					// Initials go with the comment's author, which comes first in the annotation.
					const initials = pass.pseudonyms.initials(creators.get(owner) ?? '');
					edit((s) => s.setText(element, initials));
				}
			}
		},
	});
	for (const fn of edits) await fn();
}

// ---------------------------------------------------------------------------------------------
// Formatting

/** "2024-03-04 09:15" from an ISO date (as stored, without converting time zones). */
export function formatDate(value: string): string {
	const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(value.trim());
	return match
		? `${match[1]}${match[2] ? ` ${match[2]}` : ''}${/Z$/.test(value.trim()) ? ' UTC' : ''}`
		: value.trim();
}

/** A local date and time as "2024-03-04 09:15". */
export function formatLocal(date: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Minutes as "3 hours 12 minutes". */
export function formatMinutes(total: number): string {
	if (!Number.isFinite(total) || total < 0) return String(total);
	const hours = Math.floor(total / 60);
	const minutes = Math.round(total % 60);
	const parts: string[] = [];
	if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
	if (minutes || !hours) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
	return parts.join(' ');
}

/** An ISO 8601 duration such as "PT3H12M45S" (or "P1DT2H") as "3 hours 12 minutes". */
export function formatDuration(value: string): string {
	const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(value.trim());
	if (!match) return value.trim();
	const [, d = '0', h = '0', m = '0', s = '0'] = match;
	return formatMinutes(Number(d) * 1440 + Number(h) * 60 + Number(m) + Math.round(Number(s) / 60));
}

// ---------------------------------------------------------------------------------------------
// Summaries for the page

export interface FindingRow {
	group: Group;
	label: string;
	value: string;
	count: number;
}

/** Findings with repeats merged ("Comment by: Jane Doe" × 3), in group order. */
export function summarise(findings: Finding[]): FindingRow[] {
	const rows = new Map<string, FindingRow>();
	for (const f of findings) {
		const key = `${f.group}\u0000${f.label}\u0000${f.value}`;
		const row = rows.get(key);
		if (row) row.count++;
		else rows.set(key, { group: f.group, label: f.label, value: f.value, count: 1 });
	}
	const order = GROUPS.map((g) => g.id);
	return [...rows.values()].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

export interface GroupSummary {
	group: Group;
	/** The first rows of this group. */
	rows: FindingRow[];
	/** How many more rows there are. */
	more: number;
}

/** Merged findings by group, in group order, with at most `limit` rows a group (long documents can have thousands of dated changes). */
export function groupSummaries(findings: Finding[], limit = Infinity): GroupSummary[] {
	const rows = summarise(findings);
	const out: GroupSummary[] = [];
	for (const { id } of GROUPS) {
		const mine = rows.filter((r) => r.group === id);
		if (mine.length)
			out.push({ group: id, rows: mine.slice(0, limit), more: Math.max(0, mine.length - limit) });
	}
	return out;
}

/** Values the cleaned copy still holds in the chosen groups, apart from our own replacements. */
export function leftovers(after: OfficeDocument, before: Finding[], groups: ReadonlySet<Group>): Finding[] {
	const originals = new Set(before.filter((f) => groups.has(f.group)).map((f) => `${f.group}:${f.value}`));
	return after.findings.filter(
		(f) => groups.has(f.group) && originals.has(`${f.group}:${f.value}`) && !Pseudonyms.isPseudonym(f.value),
	);
}

export const isPseudonym = Pseudonyms.isPseudonym;
