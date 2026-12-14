import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFRawStream,
	PDFRef,
	PDFString,
	type PDFObject,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cleanPdf, describeFound, formatPdfDate, readMetadata } from './logic';

/** Every string and (decoded) stream in a PDF, as one searchable text. */
async function dump(bytes: Uint8Array): Promise<string> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false });
	const parts: string[] = [];
	const visit = (obj: PDFObject): void => {
		if (obj instanceof PDFString || obj instanceof PDFHexString) parts.push(obj.decodeText());
		else if (obj instanceof PDFDict) for (const [k, v] of obj.entries()) (parts.push(k.toString()), visit(v));
		else if (obj instanceof PDFArray) obj.asArray().forEach(visit);
		else if (obj instanceof PDFRawStream) {
			visit(obj.dict);
			parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
		} else if (!(obj instanceof PDFRef)) parts.push(obj.toString());
	};
	for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj);
	return parts.join('\n');
}

async function fixture(): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false });
	const page = doc.addPage([200, 200]);
	page.drawText('Visible page text', { x: 10, y: 100, size: 12 });
	doc.setTitle('Quarterly report');
	doc.setAuthor('Jane Secret');
	doc.setCreator('Writer 9');
	doc.setProducer('Secret Producer 1.0');
	doc.setCreationDate(new Date(Date.UTC(2024, 4, 17, 13, 45, 30)));
	const { context } = doc;
	const info = context.lookup(context.trailerInfo.Info) as PDFDict;
	info.set(PDFName.of('Company'), PDFString.of('Secret Corp'));
	const xmp = context.stream('<x:xmpmeta>xmp-secret-author</x:xmpmeta>', {
		Type: 'Metadata',
		Subtype: 'XML',
	});
	doc.catalog.set(PDFName.of('Metadata'), context.register(xmp));
	const pageXmp = context.stream('<x:xmpmeta>page-xmp-secret</x:xmpmeta>', {
		Type: 'Metadata',
		Subtype: 'XML',
	});
	page.node.set(PDFName.of('Metadata'), context.register(pageXmp));
	page.node.set(PDFName.of('PieceInfo'), context.obj({ App: { Private: PDFString.of('piece-secret') } }));
	// An object nothing points to, like an old version left by an incremental save.
	context.register(context.obj({ Old: PDFString.of('orphan-secret') }));
	return doc.save({ useObjectStreams: false });
}

describe('formatPdfDate', () => {
	it('formats PDF dates', () => {
		expect(formatPdfDate("D:20240517134530+02'00'")).toBe('2024-05-17 13:45:30 +02:00');
		expect(formatPdfDate("D:20240517134530-05'30")).toBe('2024-05-17 13:45:30 -05:30');
		expect(formatPdfDate('D:20240517134530Z')).toBe('2024-05-17 13:45:30 UTC');
		expect(formatPdfDate('D:2024')).toBe('2024-01-01');
		expect(formatPdfDate('yesterday')).toBe('yesterday');
	});
});

describe('readMetadata', () => {
	it('reports fields, dates, XMP, application data and leftovers', async () => {
		const meta = await readMetadata(await fixture());
		expect(meta.fields).toEqual({
			Title: 'Quarterly report',
			Author: 'Jane Secret',
			Subject: '',
			Keywords: '',
			Creator: 'Writer 9',
			Producer: 'Secret Producer 1.0',
		});
		expect(meta.created).toBe('2024-05-17 13:45:30 UTC');
		expect(meta.modified).toBe('');
		expect(meta.otherKeys).toEqual(['Company']);
		expect(meta.xmp).toBe(2);
		expect(meta.pieceInfo).toBe(1);
		expect(meta.leftovers).toBe(1);
		expect(meta.pageCount).toBe(1);
	});

	it('sums up what a PDF carries, for a list of files', async () => {
		expect(describeFound(await readMetadata(await fixture()))).toBe(
			'Title, Author, Creator, Producer, dates, Company, XMP, app data, 1 leftover object',
		);
		const clean = await cleanPdf(await fixture(), {});
		expect(describeFound(await readMetadata(clean))).toBe('no metadata');
		const titled = await cleanPdf(await fixture(), { Title: 'Kept' }, { keepDates: true });
		expect(describeFound(await readMetadata(titled))).toBe('Title, dates');
	});
});

describe('cleanPdf', () => {
	const secrets = [
		'Jane Secret',
		'Secret Producer',
		'Secret Corp',
		'xmp-secret-author',
		'page-xmp-secret',
		'piece-secret',
		'orphan-secret',
		'Writer 9',
	];

	it('finds the secrets in the original (so the search below means something)', async () => {
		const text = await dump(await fixture());
		for (const secret of secrets) expect(text).toContain(secret);
	});

	it('removes all metadata, XMP, application data and leftovers', async () => {
		const cleaned = await cleanPdf(await fixture(), {});
		const text = await dump(cleaned);
		for (const secret of secrets) expect(text).not.toContain(secret);
		expect(text).not.toContain('Quarterly report');
		expect(text).toMatch(/\bTj\b/); // the page's content stream survives
		const meta = await readMetadata(cleaned);
		expect(Object.values(meta.fields).every((v) => v === '')).toBe(true);
		expect(meta).toMatchObject({ created: '', xmp: 0, pieceInfo: 0, leftovers: 0, otherKeys: [] });
		const doc = await PDFDocument.load(cleaned, { updateMetadata: false });
		expect(doc.context.trailerInfo.Info).toBeUndefined();
		expect(doc.getPageCount()).toBe(1);
	});

	it('keeps the fields you fill in, with Unicode', async () => {
		const cleaned = await cleanPdf(await fixture(), { Title: 'Rapport trimestriel – été', Author: ' ' });
		const meta = await readMetadata(cleaned);
		expect(meta.fields.Title).toBe('Rapport trimestriel – été');
		expect(meta.fields.Author).toBe('');
		expect(meta.created).toBe('');
		expect(await dump(cleaned)).not.toContain('Jane Secret');
	});

	it('can keep the dates', async () => {
		const meta = await readMetadata(await cleanPdf(await fixture(), {}, { keepDates: true }));
		expect(meta.created).toBe('2024-05-17 13:45:30 UTC');
		expect(meta.fields.Title).toBe('');
	});
});
