import { PDFDocument, PDFName, PDFRawStream, rgb, cmyk, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cmykGray, describeReport, grayContent, grayPdf, luma, tokenize, type GrayReport } from './logic';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const report = (): GrayReport => ({ colours: 0, images: 0, kept: new Set() });

describe('colour maths', () => {
	it('weights channels', () => {
		expect(luma(1, 1, 1)).toBeCloseTo(1);
		expect(luma(1, 0, 0)).toBeCloseTo(0.299);
		expect(cmykGray(0, 0, 0, 1)).toBe(0);
		expect(cmykGray(0, 0, 0, 0)).toBeCloseTo(1);
	});
});

describe('grayContent', () => {
	it('greys rg, RG, k and K', () => {
		const r = report();
		const out = grayContent(
			enc('q 1 0 0 rg 0 0 1 RG 0 0 10 10 re B Q 0 0 0 1 k 1 0 0 0 K'),
			() => 'other',
			r,
		);
		expect(dec(out!)).toBe(
			'q 0.299 0.299 0.299 rg 0.114 0.114 0.114 RG 0 0 10 10 re B Q 0 0 0 1 k 0 0 0 0.299 K',
		);
		expect(r.colours).toBe(4);
	});
	it('greys sc/scn in named spaces and leaves patterns and spot colours', () => {
		const r = report();
		const spaces: Record<string, 'rgb' | 'other'> = { CS0: 'rgb', CS1: 'other' };
		const out = grayContent(
			enc('/CS0 cs 0 1 0 sc /CS1 CS 0.5 SCN /Pattern cs /P0 scn /DeviceRGB CS 1 1 0 SC'),
			(n) => spaces[n] ?? 'other',
			r,
		);
		expect(dec(out!)).toBe(
			'/CS0 cs 0.587 0.587 0.587 sc /CS1 CS 0.5 SCN /Pattern cs /P0 scn /DeviceRGB CS 0.886 0.886 0.886 SC',
		);
		expect(r.kept.has('spot colours')).toBe(true);
	});
	it('ignores operators inside strings, arrays and inline images', () => {
		const src = 'BT (1 0 0 rg) Tj [(0 0 1 rg)] TJ ET BI /W 1 /H 1 ID \x01\x02 1 0 0 rg EI 0.2 0.4 0.6 rg';
		const out = grayContent(enc(src), () => 'other', report());
		expect(dec(out!)).toBe(src.replace('0.2 0.4 0.6 rg', '0.363 0.363 0.363 rg'));
		expect(grayContent(enc('0.5 g 0 0 m'), () => 'other', report())).toBeUndefined();
	});
	it('restores colour spaces with Q', () => {
		const out = grayContent(enc('/DeviceRGB cs q /DeviceGray cs 0.5 sc Q 1 0 0 sc'), () => 'other', report());
		expect(dec(out!)).toBe('/DeviceRGB cs q /DeviceGray cs 0.5 sc Q 0.299 0.299 0.299 sc');
	});
	it('tokenizes operands with positions', () => {
		const ops: string[] = [];
		tokenize(enc('1 2 m (a) Tj << /A 1 >> BDC'), (op, operands) => ops.push(`${op}:${operands.length}`));
		expect(ops).toEqual(['m:2', 'Tj:1', 'BDC:1']);
	});
});

describe('grayPdf', () => {
	it('greys a real document: vectors, text and an RGB image', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([200, 200]);
		page.drawRectangle({
			x: 10,
			y: 10,
			width: 50,
			height: 50,
			color: rgb(1, 0, 0),
			borderColor: cmyk(0, 1, 0, 0),
			borderWidth: 2,
		});
		page.drawText('Hello', { x: 10, y: 100, size: 12, color: rgb(0, 0, 1) });
		const pixels = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
		const image = doc.context.flateStream(pixels, {
			Type: 'XObject',
			Subtype: 'Image',
			Width: 2,
			Height: 2,
			ColorSpace: 'DeviceRGB',
			BitsPerComponent: 8,
		});
		const imageRef = doc.context.register(image);
		page.node.newXObject('Im0', imageRef);
		const bytes = await doc.save();

		const { bytes: out, report: r } = await grayPdf(bytes, null);
		expect(r.images).toBe(1);
		expect(r.colours).toBeGreaterThanOrEqual(3);
		const result = await PDFDocument.load(out);
		const content = result.getPages()[0]!.node.Contents()!;
		const streams = 'asArray' in content ? content.asArray().map((x) => result.context.lookup(x)) : [content];
		const text = streams.map((s) => dec(decodePDFRawStream(s as PDFRawStream).decode())).join('\n');
		expect(text).not.toMatch(/\b1 0 0 rg\b/);
		expect(text).toContain('0.299 0.299 0.299 rg');
		expect(text).toContain('0.114 0.114 0.114 rg');
		const img = [...result.context.enumerateIndirectObjects()]
			.map(([, o]) => o)
			.find(
				(o) => o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'),
			) as PDFRawStream;
		expect(img.dict.lookup(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceGray'));
		expect([...decodePDFRawStream(img).decode()]).toEqual([76, 150, 29, 255]);
		expect(describeReport(r)[0]).toMatch(/^Changed \d+ colours and 1 image to grey\.$/);
	});
});
