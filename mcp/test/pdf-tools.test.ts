import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { afterAll, describe, expect, it } from 'vitest';
import { viewPages } from '~/lib/testing/pdfjs';
import * as tooli from '../src/index';
import { samplePdf, tempDir, textPdf } from './fixtures';

const tmp = tempDir();
afterAll(() => tmp.cleanup());

const read = (path: string) => new Uint8Array(readFileSync(path));
const texts = async (path: string) => (await viewPages(read(path))).map((page) => page.text.trim());

/** A PDF whose trailer says it is encrypted (pdf-lib and pdf.js both see it as such). */
async function encryptedPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage();
	doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard' }));
	return doc.save({ useObjectStreams: false });
}

describe('pdfInfo', () => {
	it('reports pages, sizes, version and metadata', async () => {
		const path = tmp.write(
			'info.pdf',
			await textPdf(
				['one', 'two', 'three'],
				[
					[595.28, 841.89],
					[595.28, 841.89],
					[792, 612],
				],
			),
		);
		const info = await tooli.pdfInfo(path);
		expect(info.pages).toBe(3);
		expect(info.version).toBe('1.7');
		expect(info.pageSizes).toEqual([
			{
				pages: '1-2',
				width: 595.28,
				height: 841.89,
				millimetres: '210 × 297 mm',
				paper: 'A4 portrait',
				rotation: 0,
			},
			{
				pages: '3',
				width: 792,
				height: 612,
				millimetres: '279 × 216 mm',
				paper: 'Letter landscape',
				rotation: 0,
			},
		]);
		expect(info).toMatchObject({ encrypted: false, signed: false, formFields: 0 });
		expect(info.metadata!.fields.Author).toBe('Ada Lovelace');
	});

	it('counts form fields and sees rotation and signatures', async () => {
		const doc = await PDFDocument.load(await textPdf(['form']));
		doc.getForm().createTextField('name').addToPage(doc.getPage(0));
		doc.getPage(0).setRotation({ type: 'degrees', angle: 90 } as never);
		// A signature dictionary is recognised by its /ByteRange and /Contents.
		doc.context.register(doc.context.obj({ ByteRange: [0, 0, 0, 0], Contents: PDFString.of('sig') }));
		const info = await tooli.pdfInfo(tmp.write('form.pdf', await doc.save()));
		expect(info.formFields).toBe(1);
		expect(info.signed).toBe(true);
		expect(info.pageSizes[0]).toMatchObject({
			width: 841.89,
			height: 595.28,
			paper: 'A4 landscape',
			rotation: 90,
		});
	});

	it('reports encryption instead of failing, and refuses what is not a PDF', async () => {
		const info = await tooli.pdfInfo(tmp.write('locked.pdf', await encryptedPdf()));
		expect(info.encrypted).toBe(true);
		expect(info.metadata).toBeNull();
		expect(info.pages).toBe(1);
		await expect(tooli.pdfInfo(tmp.write('fake.pdf', 'hello'))).rejects.toThrow(/valid PDF/);
		await expect(tooli.pdfInfo(tmp.path('missing.pdf'))).rejects.toThrow(/No such file/);
	});
});

describe('pdfMerge', () => {
	it('joins PDFs in order into a new file', async () => {
		const a = tmp.write('a.pdf', await textPdf(['alpha 1', 'alpha 2']));
		const b = tmp.write('b.pdf', await textPdf(['bravo 1']));
		const result = await tooli.pdfMerge([b, a], tmp.path('merged.pdf'));
		expect(result.pages).toBe(3);
		expect(result.inputs.map((input) => input.pages)).toEqual([1, 2]);
		expect(await texts(result.output)).toEqual(['bravo 1', 'alpha 1', 'alpha 2']);
	});

	it('refuses to overwrite, to write over an input, and names the file that fails', async () => {
		const a = tmp.path('a.pdf');
		const b = tmp.path('b.pdf');
		await expect(tooli.pdfMerge([a, b], tmp.path('merged.pdf'))).rejects.toThrow(/already exists/);
		await expect(tooli.pdfMerge([a, b], a)).rejects.toThrow(/is the input file/);
		await expect(tooli.pdfMerge([a], tmp.path('one.pdf'))).rejects.toThrow(/at least two/);
		const locked = tmp.write('locked-merge.pdf', await encryptedPdf());
		await expect(tooli.pdfMerge([a, locked], tmp.path('m.pdf'))).rejects.toThrow(
			`${locked}: This PDF is encrypted`,
		);
		await expect(tooli.pdfMerge([a, b], tmp.path('no-such-folder/m.pdf'))).rejects.toThrow(/does not exist/);
		expect(existsSync(tmp.path('m.pdf'))).toBe(false);
	});
});

describe('pdfSplit', () => {
	it('writes one file per range into a new folder', async () => {
		const path = tmp.write('book.pdf', await textPdf(['p1', 'p2', 'p3', 'p4']));
		const result = await tooli.pdfSplit(path, { pages: '1-2, 3-', outputDir: tmp.path('parts') });
		expect(result.files.map((f) => f.path)).toEqual([
			tmp.path('parts/book-p1-2.pdf'),
			tmp.path('parts/book-p3-4.pdf'),
		]);
		expect(result.files.map((f) => f.pages)).toEqual(['1-2', '3-4']);
		expect(await texts(result.files[1]!.path)).toEqual(['p3', 'p4']);
		expect(result.description).toBe('2 files: pages 1–2; 3–4');
	});

	it('splits every page by default, next to the input, and by fixed sizes', async () => {
		const path = tmp.path('book.pdf');
		const each = await tooli.pdfSplit(path);
		expect(each.files.map((f) => f.path)).toEqual([1, 2, 3, 4].map((n) => tmp.path(`book-p${n}.pdf`)));
		const every = await tooli.pdfSplit(path, { mode: 'every', every: 3, outputDir: tmp.path('every') });
		expect(every.files.map((f) => f.pages)).toEqual(['1-3', '4']);
		const removed = await tooli.pdfSplit(path, { mode: 'remove', pages: '2', outputDir: tmp.path('every') });
		expect(await texts(removed.files[0]!.path)).toEqual(['p1', 'p3', 'p4']);
	});

	it('writes nothing when any name is taken, and does not create folder chains', async () => {
		const path = tmp.path('book.pdf');
		const before = readdirSync(tmp.path('parts')).sort();
		// book-p1-2.pdf exists already, book-p3.pdf would be new: neither is written.
		await expect(tooli.pdfSplit(path, { pages: '1-2, 3', outputDir: tmp.path('parts') })).rejects.toThrow(
			/already exists/,
		);
		expect(readdirSync(tmp.path('parts')).sort()).toEqual(before);
		await expect(tooli.pdfSplit(path, { outputDir: tmp.path('x/y') })).rejects.toThrow(/does not exist/);
		expect(existsSync(tmp.path('x'))).toBe(false);
		await expect(tooli.pdfSplit(path, { outputDir: path })).rejects.toThrow(/is a file/);
		await expect(tooli.pdfSplit(path, { pages: '9' })).rejects.toThrow(/Page 9 doesn't exist/);
		await expect(tooli.pdfSplit(path, { mode: 'every' })).rejects.toThrow(/every/);
	});
});

describe('pdfRotate', () => {
	it('turns the chosen pages, adding to their rotation', async () => {
		const path = tmp.write('turn.pdf', await textPdf(['a', 'b', 'c']));
		const result = await tooli.pdfRotate(path, { angle: 90, pages: '2-' });
		expect(result.output).toBe(tmp.path('turn-rotated.pdf'));
		expect(result.description).toBe('Turns pages 2–3 by 90° clockwise.');
		const again = await tooli.pdfRotate(result.output, { angle: -90, pages: '3' });
		const doc = await PDFDocument.load(read(again.output));
		expect(doc.getPages().map((page) => page.getRotation().angle)).toEqual([0, 90, 0]);
		await expect(tooli.pdfRotate(path, { angle: 45 })).rejects.toThrow(/90, 180 or 270/);
	});
});

describe('pdfCompress', () => {
	it('optimises losslessly, keeping the text, and writes nothing when it cannot shrink', async () => {
		const doc = await PDFDocument.load(await textPdf(['keep this text']));
		// An uncompressed stream nothing uses, and XMP metadata: both go.
		doc.context.register(doc.context.stream('0 0 m 10 10 l S\n'.repeat(2000)));
		doc.catalog.set(
			PDFName.of('Metadata'),
			doc.context.register(doc.context.stream('<x:xmpmeta/>'.repeat(200))),
		);
		const path = tmp.write('big.pdf', await doc.save({ useObjectStreams: false }));
		const result = await tooli.pdfCompress(path);
		expect(result.output).toBe(tmp.path('big-compressed.pdf'));
		expect(result.bytesAfter).toBeLessThan(result.bytesBefore / 2);
		expect(result.change).toMatch(/^−\d+% \(/);
		expect(await texts(result.output!)).toEqual(['keep this text']);
		expect((await tooli.pdfMetadata(result.output!)).xmpStreams).toBe(0);

		// A fresh pdf-lib file has nothing to remove.
		const tight = await tooli.pdfCompress(tmp.write('tight.pdf', await textPdf(['tight'])));
		expect(tight.output).toBeNull();
		expect(tight.description).toMatch(/nothing was written/);
		expect(existsSync(tmp.path('tight-compressed.pdf'))).toBe(false);
	});
});

describe('pdfPageNumbers', () => {
	it('numbers the chosen pages from the start number', async () => {
		const path = tmp.write('numbers.pdf', await textPdf(['cover', 'intro', 'body']));
		const result = await tooli.pdfPageNumbers(path, { pages: '2-', format: 'Page {n} of {total}' });
		expect(result.description).toBe('Numbers pages 2–3, from “Page 1 of 2” to “Page 2 of 2”.');
		const pages = await texts(result.output);
		expect(pages[0]).toBe('cover');
		expect(pages[1]).toMatch(/Page 1 of 2/);
		expect(pages[2]).toMatch(/Page 2 of 2/);
		const bates = await tooli.pdfPageNumbers(path, {
			format: 'ACME-{n}',
			start: 7,
			digits: 6,
			outputPath: tmp.path('bates.pdf'),
		});
		expect((await texts(bates.output))[2]).toMatch(/ACME-000009/);
	});

	it('explains bad options', async () => {
		const path = tmp.path('numbers.pdf');
		await expect(tooli.pdfPageNumbers(path, { color: 'red' })).rejects.toThrow(/#rrggbb/);
		await expect(tooli.pdfPageNumbers(path, { size: 1, outputPath: tmp.path('n1.pdf') })).rejects.toThrow(
			/font size/,
		);
		await expect(
			tooli.pdfPageNumbers(path, { format: 'Seite {n} – Größe', outputPath: tmp.path('n2.pdf') }),
		).resolves.toBeTruthy();
		await expect(
			tooli.pdfPageNumbers(path, { format: '第 {n} 页', outputPath: tmp.path('n3.pdf') }),
		).rejects.toThrow(/can't show/);
	});
});

describe('pdfWatermark', () => {
	it('stamps the chosen pages only', async () => {
		const path = tmp.write('mark.pdf', await textPdf(['first', 'second']));
		const result = await tooli.pdfWatermark(path, { text: 'DRAFT', pages: '1', layout: 'tile' });
		expect(result.output).toBe(tmp.path('mark-watermarked.pdf'));
		expect(result.description).toBe('Adds “DRAFT” to page 1.');
		const [first, second] = await texts(result.output);
		expect(first).toMatch(/DRAFT/);
		expect(second).toBe('second');
		await expect(tooli.pdfWatermark(path, { text: ' ' })).rejects.toThrow(/Enter the watermark text/);
		await expect(tooli.pdfWatermark(path, { text: 'x', opacity: 0 })).rejects.toThrow(/opacity/);
	});
});

describe('pdfToText', () => {
	it('returns the text with page markers and reports pages without text', async () => {
		const path = tmp.write('read.pdf', await textPdf(['Hello world', '', 'Last page']));
		const result = await tooli.pdfToText(path);
		expect(result.text).toBe(
			'--- Page 1 ---\n\nHello world\n\n--- Page 2 ---\n\n--- Page 3 ---\n\nLast page',
		);
		expect(result.emptyPages).toBe('page 2');
		expect(result.truncated).toBe(false);
		const some = await tooli.pdfToText(path, { pages: '3', pageBreak: 'none' });
		expect(some.text).toBe('Last page');
		expect(some.summary).toBe('page 3 · 2 words · 9 characters');
	});

	it('truncates long text or writes it to a new file', async () => {
		const path = tmp.path('read.pdf');
		const short = await tooli.pdfToText(path, { maxCharacters: 5, pageBreak: 'blank' });
		expect(short).toMatchObject({ text: 'Hello', truncated: true });
		const written = await tooli.pdfToText(path, { outputPath: tmp.path('read.txt') });
		expect(written.text).toBeUndefined();
		expect(readFileSync(written.output!, 'utf8')).toContain('Last page');
		await expect(tooli.pdfToText(path, { outputPath: tmp.path('read.txt') })).rejects.toThrow(
			/already exists/,
		);
		await expect(tooli.pdfToText(path, { maxCharacters: 0 })).rejects.toThrow(/maxCharacters/);
	});

	it('explains files it cannot read', async () => {
		await expect(tooli.pdfToText(tmp.write('not.pdf', 'plain text'))).rejects.toThrow(/valid PDF/);
		await expect(tooli.pdfToText(tmp.write('sample.pdf', await samplePdf()))).resolves.toMatchObject({
			emptyPages: 'page 1',
		});
	});
});
