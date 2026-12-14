import {
	concatTransformationMatrix,
	drawObject,
	PDFDocument,
	PDFName,
	popGraphicsState,
	pushGraphicsState,
	type PDFRef,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { drawnSizes, multiply, readOperators, type Matrix } from './scan';

function image(doc: PDFDocument, width = 10, height = 10): PDFRef {
	const samples = new Uint8Array(width * height * 3).fill(128);
	return doc.context.register(
		doc.context.flateStream(samples, {
			Type: 'XObject',
			Subtype: 'Image',
			Width: width,
			Height: height,
			ColorSpace: 'DeviceRGB',
			BitsPerComponent: 8,
		}),
	);
}

/** Save and reload, so content streams are read back as a real file's would be. */
async function reload(doc: PDFDocument): Promise<PDFDocument> {
	return PDFDocument.load(await doc.save());
}

function sizes(map: Map<string, { width: number; height: number }>, ref: PDFRef) {
	const size = map.get(ref.tag);
	return size && { width: Math.round(size.width * 100) / 100, height: Math.round(size.height * 100) / 100 };
}

describe('readOperators', () => {
	it('reads operators and their operands', () => {
		const seen: [string, unknown[]][] = [];
		readOperators(new TextEncoder().encode('q 1 0 0 1 .5 -2 cm /Im1 Do Q'), (op, args) =>
			seen.push([op, args]),
		);
		expect(seen).toEqual([
			['q', []],
			['cm', [1, 0, 0, 1, 0.5, -2]],
			['Do', ['/Im1']],
			['Q', []],
		]);
	});

	it('skips strings, comments, dictionaries and inline image data', () => {
		const content = [
			'BT (a \\) Do \\( (nested) Q) Tj <48 51> Tj ET',
			'% 1 0 0 1 0 0 cm /Fake Do',
			'/Span <</MCID 0 /Alt (Q cm Do)>> BDC EMC',
			'BI /W 2 /H 1 /BPC 8 /CS /G ID \x00Q Do cm\xff EI',
			'[(x) 120 (y)] TJ',
			'/Im2 Do',
		].join('\n');
		const ops: string[] = [];
		readOperators(new Uint8Array([...content].map((c) => c.charCodeAt(0))), (op) => ops.push(op));
		expect(ops).toEqual(['BT', 'Tj', 'Tj', 'ET', 'BDC', 'EMC', 'BI', 'TJ', 'Do']);
	});
});

describe('drawnSizes', () => {
	it('multiplies matrices in PDF order', () => {
		const scale: Matrix = [2, 0, 0, 3, 0, 0];
		const move: Matrix = [1, 0, 0, 1, 10, 20];
		expect(multiply(scale, move)).toEqual([2, 0, 0, 3, 10, 20]);
		expect(multiply(move, scale)).toEqual([2, 0, 0, 3, 20, 60]);
	});

	it('finds the largest size each image is drawn at', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([600, 800]);
		const a = image(doc);
		const b = image(doc);
		const unused = image(doc);
		const nameA = page.node.newXObject('A', a);
		const nameB = page.node.newXObject('B', b);
		page.node.newXObject('C', unused);
		page.pushOperators(
			pushGraphicsState(),
			concatTransformationMatrix(200, 0, 0, 100, 50, 60),
			drawObject(nameA),
			popGraphicsState(),
			// Twice the size, nested: the larger use counts.
			pushGraphicsState(),
			concatTransformationMatrix(2, 0, 0, 2, 0, 0),
			concatTransformationMatrix(200, 0, 0, 100, 0, 0),
			drawObject(nameA),
			popGraphicsState(),
			// Turned a quarter: its own width runs up the page.
			pushGraphicsState(),
			concatTransformationMatrix(0, 72, -144, 0, 300, 300),
			drawObject(nameB),
			popGraphicsState(),
		);
		const found = drawnSizes(await reload(doc));
		expect(sizes(found, a)).toEqual({ width: 400, height: 200 });
		expect(sizes(found, b)).toEqual({ width: 72, height: 144 });
		expect(found.has(unused.tag)).toBe(false);
	});

	it('follows forms, their matrices and the page user unit', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([600, 800]);
		page.node.set(PDFName.of('UserUnit'), doc.context.obj(2));
		const img = image(doc);
		const form = doc.context.register(
			doc.context.formXObject(
				[
					pushGraphicsState(),
					concatTransformationMatrix(50, 0, 0, 25, 0, 0),
					drawObject('Im'),
					popGraphicsState(),
				],
				{
					BBox: [0, 0, 100, 100],
					Matrix: [3, 0, 0, 3, 0, 0],
					Resources: { XObject: { Im: img } },
				},
			),
		);
		const formName = page.node.newXObject('F', form);
		page.pushOperators(drawObject(formName));
		// 50 × 25, scaled 3 by the form's matrix and 2 by the user unit.
		expect(sizes(drawnSizes(await reload(doc)), img)).toEqual({ width: 300, height: 150 });
	});

	it('follows annotation appearances into their rectangles', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([600, 800]);
		const img = image(doc);
		const appearance = doc.context.register(
			doc.context.formXObject(
				[
					pushGraphicsState(),
					concatTransformationMatrix(100, 0, 0, 50, 0, 0),
					drawObject('Im'),
					popGraphicsState(),
				],
				{ BBox: [0, 0, 100, 50], Resources: { XObject: { Im: img } } },
			),
		);
		const annot = doc.context.register(
			doc.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [100, 100, 400, 250], AP: { N: appearance } }),
		);
		page.node.set(PDFName.of('Annots'), doc.context.obj([annot]));
		expect(sizes(drawnSizes(await reload(doc)), img)).toEqual({ width: 300, height: 150 });
	});

	it("doesn't loop on a form that draws itself", async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([600, 800]);
		const img = image(doc);
		const form = doc.context.nextRef();
		doc.context.assign(
			form,
			doc.context.formXObject([drawObject('Self'), drawObject('Im')], {
				BBox: [0, 0, 10, 10],
				Resources: { XObject: { Self: form, Im: img } },
			}),
		);
		page.pushOperators(drawObject(page.node.newXObject('F', form)));
		expect(sizes(drawnSizes(await reload(doc)), img)).toEqual({ width: 1, height: 1 });
	});
});
