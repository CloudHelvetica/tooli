import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { annotationPages, appearanceMatrix, bakeAppearance } from './pdf-annotations';
import { viewPages } from './testing/pdfjs';

describe('appearanceMatrix', () => {
	it('moves and scales the bounding box onto the rectangle', () => {
		expect(appearanceMatrix([10, 20, 110, 70], [0, 0, 100, 50])).toEqual([1, 0, 0, 1, 10, 20]);
		expect(appearanceMatrix([110, 70, 10, 20], [0, 0, 50, 25])).toEqual([2, 0, 0, 2, 10, 20]);
		expect(appearanceMatrix([0, 0, 10, 10], [5, 5, 15, 15])).toEqual([1, 0, 0, 1, -5, -5]);
	});

	it('accounts for the appearance’s own matrix', () => {
		// Turned 90° anticlockwise: the 100 × 50 box becomes 50 × 100, left of the y axis.
		expect(appearanceMatrix([10, 20, 60, 120], [0, 0, 100, 50], [0, 1, -1, 0, 0, 0])).toEqual([
			1, 0, 0, 1, 60, 20,
		]);
	});

	it('gives up on empty boxes', () => {
		expect(appearanceMatrix([0, 0, 0, 10], [0, 0, 10, 10])).toBeUndefined();
		expect(appearanceMatrix([0, 0, 10, 10], [0, 0, 10, 0])).toBeUndefined();
	});
});

describe('bakeAppearance', () => {
	async function withNote(flags: number): Promise<{ doc: PDFDocument; baked: boolean }> {
		const doc = await PDFDocument.create();
		const page = doc.addPage([300, 300]);
		const appearance = doc.context.stream('BT /F1 12 Tf 2 4 Td (Stamped) Tj ET', {
			BBox: [0, 0, 100, 20],
			Resources: { Font: { F1: doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }) } },
		});
		const annot = doc.context.obj({
			Type: 'Annot',
			Subtype: 'FreeText',
			Rect: [50, 200, 150, 220],
			F: flags,
			AP: { N: doc.context.register(appearance) },
		});
		const ref = doc.context.register(annot);
		page.node.addAnnot(ref);
		expect(annotationPages(doc).get(ref.tag)).toBe(page);
		const baked = bakeAppearance(doc, page, annot);
		page.node.removeAnnot(ref);
		return { doc, baked };
	}

	it('draws a visible annotation into the page', async () => {
		const { doc, baked } = await withNote(4);
		expect(baked).toBe(true);
		const [view] = await viewPages(await doc.save());
		expect(view!.items).toMatchObject([{ str: 'Stamped', x: 52, y: 204 }]);
		const stream = doc.context.lookup(doc.getPage(0).node.Resources()!.get(PDFName.of('XObject')));
		expect(stream).toBeDefined();
	});

	it('skips hidden annotations', async () => {
		const { doc, baked } = await withNote(2);
		expect(baked).toBe(false);
		const [view] = await viewPages(await doc.save());
		expect(view!.items).toEqual([]);
	});
});
