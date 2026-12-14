import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { countPages, mergePdfs } from './logic';

/** A PDF whose pages have distinct widths, so order can be checked after merging. */
async function fixture(widths: number[], title?: string): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (const w of widths) doc.addPage([w, 500]);
	if (title) doc.setTitle(title);
	return doc.save();
}

const widthsOf = async (bytes: Uint8Array) =>
	(await PDFDocument.load(bytes)).getPages().map((p) => p.getWidth());

describe('pdf-merge', () => {
	it('counts pages', async () => {
		expect(await countPages(await fixture([100, 200, 300]))).toBe(3);
	});

	it('merges files in order', async () => {
		const merged = await mergePdfs([
			await fixture([100, 101]),
			await fixture([200]),
			await fixture([300, 301]),
		]);
		expect(await widthsOf(merged)).toEqual([100, 101, 200, 300, 301]);
	});

	it('does not carry over or add document metadata', async () => {
		const merged = await mergePdfs([await fixture([100], 'Secret title')]);
		const text = new TextDecoder('latin1').decode(merged);
		expect(text).not.toMatch(/Secret title|pdf-lib|Producer/);
	});

	it('does not carry over fillable form fields (only how they look)', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([400, 400]);
		doc.getForm().createTextField('name').addToPage(page);
		const merged = await PDFDocument.load(await mergePdfs([await doc.save()]));
		expect(merged.getForm().getFields()).toHaveLength(0);
		expect(merged.getPage(0).node.Annots()?.size()).toBe(1);
	});

	it('names the file that failed', async () => {
		await expect(mergePdfs([await fixture([100]), new Uint8Array([1, 2, 3])])).rejects.toThrow(
			"File 2: This doesn't look like a valid PDF.",
		);
		await expect(mergePdfs([])).rejects.toThrow('Add at least one PDF.');
	});
});
