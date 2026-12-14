import { deflateSync } from 'node:zlib';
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
	StandardFonts,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { concatBytes } from '~/lib/zip';
import { PNG_SIGNATURE, pngChunk } from '~/lib/testing/images';
import {
	boxFromPoints,
	boxPixels,
	describeBoxes,
	findText,
	redactPdf,
	sameBox,
	segmentBox,
	type TextRun,
} from './logic';

/** A real, decodable 2×2 white PNG. */
function whitePng(): Uint8Array {
	const ihdr = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
	const rows = new Uint8Array([0, 255, 255, 255, 255, 255, 255, 0, 255, 255, 255, 255, 255, 255]);
	return concatBytes([
		PNG_SIGNATURE,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', new Uint8Array(deflateSync(rows))),
		pngChunk('IEND', new Uint8Array()),
	]);
}

const SECRETS = [
	'PAGETEXTSECRET',
	'TITLESECRET',
	'XMPSECRET',
	'OUTLINESECRET',
	'FORMSECRET',
	'ATTACHSECRET',
	'LEFTOVERSECRET',
	'ANNOTSECRET',
	'ALTSECRET',
];

const hex = (text: string) =>
	[...text].map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join('');

/** Everything in the file as text, with streams decompressed. */
async function dump(bytes: Uint8Array): Promise<string> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false });
	const parts: string[] = [];
	for (const [, obj] of doc.context.enumerateIndirectObjects()) {
		if (obj instanceof PDFRawStream) {
			parts.push(obj.dict.toString());
			parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
		} else {
			parts.push(obj.toString());
		}
	}
	const text = parts.join('\n');
	return `${text}\n${text.toUpperCase()}`;
}

const hex16 = (text: string) =>
	[...text].map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()).join('');

/** Whether `secret` appears as plain text, hex or UTF-16 hex (how pdf-lib writes text strings). */
const leaks = (text: string, secret: string) =>
	text.includes(secret) || text.includes(hex(secret)) || text.includes(hex16(secret));

/** A 3-page PDF with secrets on page 1 and in every place that can repeat page content. */
async function secretPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false });
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const [p1, p2, p3] = [doc.addPage([600, 800]), doc.addPage([600, 800]), doc.addPage([600, 800])];
	p1.drawText('PAGETEXTSECRET', { x: 72, y: 700, font, size: 12 });
	p2.drawText('PAGE2PUBLIC', { x: 72, y: 700, font, size: 12 });
	p3.drawText('PAGE3PUBLIC', { x: 72, y: 700, font, size: 12 });
	doc.setTitle('TITLESECRET');
	const { context, catalog } = doc;

	const xmp = context.stream('<x:xmpmeta>XMPSECRET</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' });
	catalog.set(PDFName.of('Metadata'), context.register(xmp));

	const outline = context.register(context.obj({ Title: PDFString.of('OUTLINESECRET') }));
	catalog.set(
		PDFName.of('Outlines'),
		context.register(context.obj({ First: outline, Last: outline, Count: 1 })),
	);

	const widget = context.obj({
		Type: 'Annot',
		Subtype: 'Widget',
		FT: 'Tx',
		T: PDFString.of('ssn'),
		V: PDFString.of('FORMSECRET'),
		Rect: [72, 600, 300, 620],
		P: p1.ref,
	});
	const widgetRef = context.register(widget);
	p1.node.set(PDFName.of('Annots'), context.obj([widgetRef]));
	catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [widgetRef] }));

	const note = context.register(
		context.obj({
			Type: 'Annot',
			Subtype: 'Text',
			Contents: PDFString.of('ANNOTSECRET'),
			Rect: [0, 0, 10, 10],
		}),
	);
	p1.node.set(PDFName.of('Annots'), context.obj([widgetRef, note]));

	const tag = context.obj({ S: 'Figure', Alt: PDFString.of('ALTSECRET'), Pg: p1.ref });
	catalog.set(
		PDFName.of('StructTreeRoot'),
		context.register(context.obj({ Type: 'StructTreeRoot', K: tag })),
	);

	const attachment = context.register(context.stream('ATTACHSECRET', { Type: 'EmbeddedFile' }));
	const spec = context.obj({ Type: 'Filespec', F: PDFString.of('a.txt'), EF: { F: attachment } });
	const dest = context.obj([p1.ref, PDFName.of('Fit')]);
	catalog.set(
		PDFName.of('Names'),
		context.obj({
			EmbeddedFiles: { Names: [PDFHexString.fromText('a.txt'), spec] },
			Dests: { Names: [PDFString.of('start'), dest] },
		}),
	);

	// A link on page 2 that points at page 1: must not drag page 1's old content back in.
	const link = context.obj({
		Type: 'Annot',
		Subtype: 'Link',
		Rect: [72, 500, 200, 520],
		Dest: [p1.ref, PDFName.of('Fit')],
	});
	p2.node.set(PDFName.of('Annots'), context.obj([context.register(link)]));

	context.register(context.obj({ Leftover: PDFString.of('LEFTOVERSECRET') }));
	return doc.save();
}

describe('pdf-redact geometry', () => {
	it('builds boxes from two points in any order, clipped to the page', () => {
		expect(boxFromPoints(0.5, 0.6, 0.2, 0.1)).toEqual({ x: 0.2, y: 0.1, w: 0.3, h: 0.5 });
		const clipped = boxFromPoints(-0.2, 0.9, 0.3, 1.4);
		expect(clipped.x).toBe(0);
		expect(clipped.y).toBe(0.9);
		expect(clipped.w).toBeCloseTo(0.3);
		expect(clipped.h).toBeCloseTo(0.1);
	});

	it('rounds pixel rectangles outwards', () => {
		expect(boxPixels({ x: 0.101, y: 0.2, w: 0.3, h: 0.0999 }, 100, 100)).toEqual({
			x: 10,
			y: 20,
			w: 31,
			h: 10,
		});
		expect(boxPixels({ x: 0.95, y: 0.95, w: 0.2, h: 0.2 }, 100, 100)).toEqual({ x: 95, y: 95, w: 5, h: 5 });
	});

	it('compares boxes with a tolerance', () => {
		expect(sameBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { x: 0.10000001, y: 0.2, w: 0.3, h: 0.4 })).toBe(true);
		expect(sameBox({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { x: 0.11, y: 0.2, w: 0.3, h: 0.4 })).toBe(false);
	});
});

describe('pdf-redact text search', () => {
	const run = (str: string, x = 100, y = 700): TextRun => ({
		str,
		transform: [12, 0, 0, 12, x, y],
		width: str.length * 6,
		height: 12,
	});

	it('finds matches ignoring case, including overlapping ones', () => {
		expect(findText([run('Hello World, hello')], 'hello')).toEqual([
			{ run: 0, start: 0, end: 5 },
			{ run: 0, start: 13, end: 18 },
		]);
		expect(findText([run('aaaa')], 'aa')).toEqual([{ run: 0, start: 0, end: 4 }]);
		expect(findText([run('nothing')], 'zzz')).toEqual([]);
		expect(findText([run('text')], '   ')).toEqual([]);
	});

	it('matches across runs and ignores whitespace', () => {
		const runs = [run('Name: John'), run('Smith, born')];
		expect(findText(runs, 'john smith')).toEqual([
			{ run: 0, start: 6, end: 10 },
			{ run: 1, start: 0, end: 5 },
		]);
		expect(findText([run('John  Smith')], 'JohnSmith')).toEqual([{ run: 0, start: 0, end: 11 }]);
	});

	it('handles characters that change length when lowercased', () => {
		expect(findText([run('İstanbul')], 'istanbul')).toEqual([]);
		expect(findText([run('xİy')], 'i̇')).toEqual([{ run: 0, start: 1, end: 2 }]);
	});

	const view = { width: 600, height: 800 };
	const toView = (x: number, y: number) => [x, 800 - y];

	it('boxes the matched part of a run, with a margin', () => {
		const box = segmentBox(run('Hello World'), 6, 11, toView, view)!;
		// "World" starts 36 pt in and is 30 pt wide; the font is 12 pt.
		expect(box.x * 600).toBeCloseTo(100 + 36 - 1.44);
		expect((box.x + box.w) * 600).toBeCloseTo(100 + 66 + 1.44);
		expect(box.y * 800).toBeCloseTo(800 - 700 - 12.6);
		expect((box.y + box.h) * 800).toBeCloseTo(800 - 700 + 3.6);
	});

	it('uses the measure for proportional fonts', () => {
		const measure = (text: string) => [...text].reduce((sum, ch) => sum + (ch === 'W' ? 3 : 1), 0);
		const box = segmentBox(run('Hello World'), 6, 7, toView, view, measure)!;
		// "W" is 3 of 13 units wide: from 6/13 to 9/13 of the 66 pt run.
		expect(box.x * 600).toBeCloseTo(100 + (66 * 6) / 13 - 1.44);
		expect((box.x + box.w) * 600).toBeCloseTo(100 + (66 * 9) / 13 + 1.44);
	});

	it('boxes rotated text by its corners', () => {
		const vertical: TextRun = { str: 'ABCD', transform: [0, 10, -10, 0, 300, 400], width: 40, height: 10 };
		const box = segmentBox(vertical, 0, 4, toView, view)!;
		// Text runs upwards from (300, 400): x spans the font height, y the run.
		expect(box.x * 600).toBeCloseTo(300 - 10.5);
		expect((box.x + box.w) * 600).toBeCloseTo(300 + 3);
		expect(box.y * 800).toBeCloseTo(800 - 400 - 40 - 1.2);
		expect((box.y + box.h) * 800).toBeCloseTo(800 - 400 + 1.2);
	});

	it('skips empty or degenerate runs', () => {
		expect(segmentBox({ ...run(''), str: '' }, 0, 0, toView, view)).toBeUndefined();
		expect(segmentBox({ ...run('x'), transform: [0, 0, 0, 0, 0, 0] }, 0, 1, toView, view)).toBeUndefined();
	});
});

describe('redactPdf', () => {
	it('replaces redacted pages with images and leaves no trace of their text anywhere', async () => {
		const source = await secretPdf();
		const before = await dump(source);
		for (const secret of SECRETS) expect(leaks(before, secret), secret).toBe(true);

		const out = await redactPdf(source, [
			{ index: 0, image: whitePng(), format: 'png', width: 600, height: 800 },
		]);
		const after = await dump(out);
		for (const secret of SECRETS) expect(leaks(after, secret), secret).toBe(false);
		expect(leaks(after, 'PAGE2PUBLIC')).toBe(true);
		expect(leaks(after, 'PAGE3PUBLIC')).toBe(true);

		const doc = await PDFDocument.load(out, { updateMetadata: false });
		expect(doc.getPageCount()).toBe(3);
		const page = doc.getPage(0);
		expect(page.getSize()).toEqual({ width: 600, height: 800 });
		expect(page.getRotation().angle).toBe(0);
		expect(page.node.Annots()).toBeUndefined();
		expect(page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().map(String)).toEqual([
			'/Im0',
		]);
		expect(doc.getTitle()).toBeUndefined();
		expect(doc.catalog.get(PDFName.of('Outlines'))).toBeUndefined();
		expect(doc.catalog.get(PDFName.of('AcroForm'))).toBeUndefined();
		const names = doc.catalog.lookup(PDFName.of('Names'), PDFDict);
		expect(names.keys().map(String)).toEqual(['/Dests']);

		// The link on page 2 still leads to page 1, now the image page.
		const link = doc.getPage(1).node.Annots()!.lookup(0, PDFDict);
		const target = link.lookup(PDFName.of('Dest'), PDFArray).get(0);
		expect(target).toBeInstanceOf(PDFRef);
		expect((target as PDFRef).tag).toBe(page.ref.tag);
	});

	it('keeps pages without boxes as they were, and checks page numbers', async () => {
		const source = await secretPdf();
		const out = await redactPdf(source, []);
		const after = await dump(out);
		expect(leaks(after, 'PAGETEXTSECRET')).toBe(true);
		expect(leaks(after, 'TITLESECRET')).toBe(false);
		await expect(
			redactPdf(source, [{ index: 3, image: whitePng(), format: 'png', width: 1, height: 1 }]),
		).rejects.toThrow("Page 4 doesn't exist.");
	});

	it('does not inherit a rotation or crop box from the page tree', async () => {
		const doc = await PDFDocument.create({ updateMetadata: false });
		doc.addPage([600, 800]);
		const tree = doc.catalog.Pages();
		tree.set(PDFName.of('Rotate'), doc.context.obj(90));
		tree.set(PDFName.of('CropBox'), doc.context.obj([0, 0, 100, 100]));
		const out = await redactPdf(await doc.save(), [
			{ index: 0, image: whitePng(), format: 'png', width: 800, height: 600 },
		]);
		const page = (await PDFDocument.load(out)).getPage(0);
		expect(page.getRotation().angle).toBe(0);
		expect(page.getCropBox()).toEqual({ x: 0, y: 0, width: 800, height: 600 });
	});
});

describe('describeBoxes', () => {
	it('summarises boxes per page', () => {
		expect(describeBoxes([0, 0])).toBe('No boxes yet.');
		expect(describeBoxes([0, 1, 0])).toBe('1 box on page 2');
		expect(describeBoxes([2, 0, 1])).toBe('3 boxes on 2 pages');
	});
});
