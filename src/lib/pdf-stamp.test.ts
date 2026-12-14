import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
	assertDrawable,
	drawViewText,
	hexColor,
	pageFrame,
	quarterTurn,
	toUserSpace,
	unsupportedCharacters,
	viewSize,
	type PageFrame,
} from './pdf-stamp';
import { viewPages } from './testing/pdfjs';

const frame = (rotation: PageFrame['rotation']): PageFrame => ({
	x: 10,
	y: 20,
	width: 200,
	height: 300,
	rotation,
});

describe('page geometry', () => {
	it('rounds angles to quarter turns', () => {
		expect(quarterTurn(-90)).toBe(270);
		expect(quarterTurn(450)).toBe(90);
		expect(quarterTurn(100)).toBe(90);
	});

	it('swaps the size of turned pages', () => {
		expect(viewSize(frame(0))).toEqual({ width: 200, height: 300 });
		expect(viewSize(frame(90))).toEqual({ width: 300, height: 200 });
		expect(viewSize(frame(270))).toEqual({ width: 300, height: 200 });
	});

	it('maps the displayed bottom-left corner to the right user-space corner', () => {
		expect(toUserSpace(frame(0), 0, 0)).toEqual({ x: 10, y: 20 });
		// Turned clockwise, the bottom-right corner ends up bottom-left.
		expect(toUserSpace(frame(90), 0, 0)).toEqual({ x: 210, y: 20 });
		expect(toUserSpace(frame(180), 0, 0)).toEqual({ x: 210, y: 320 });
		expect(toUserSpace(frame(270), 0, 0)).toEqual({ x: 10, y: 320 });
		// …and the displayed top-right corner to the opposite one.
		expect(toUserSpace(frame(90), 300, 200)).toEqual({ x: 10, y: 320 });
	});

	it('reads the visible box and rotation of a page', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([400, 500]);
		page.setCropBox(50, 60, 1000, 100);
		page.setRotation(degrees(-90));
		expect(pageFrame(page)).toEqual({ x: 50, y: 60, width: 350, height: 100, rotation: 270 });
	});
});

describe('fonts and colours', () => {
	it('finds characters the standard fonts lack', async () => {
		const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
		expect(unsupportedCharacters(font, 'Café – €5 “ok”')).toEqual([]);
		expect(unsupportedCharacters(font, 'Hi 你好你 😀')).toEqual(['你', '好', '😀']);
		expect(() => assertDrawable(font, 'Page 1')).not.toThrow();
		expect(() => assertDrawable(font, 'Straße №1', 'The watermark')).toThrow(
			/^The watermark has characters .* \(№\)/,
		);
	});

	it('parses hex colours', () => {
		expect(hexColor('#ff0000')).toEqual(rgb(1, 0, 0));
		expect(hexColor('0f0')).toEqual(rgb(0, 1, 0));
		expect(hexColor('nonsense')).toEqual(rgb(0, 0, 0));
	});
});

describe('drawViewText', () => {
	it('draws upright text where the reader sees it, whatever the rotation', async () => {
		const doc = await PDFDocument.create();
		const font = await doc.embedFont(StandardFonts.Helvetica);
		for (const rotation of [0, 90, 180, 270]) {
			const page = doc.addPage([200, 300]);
			page.setCropBox(10, 20, 180, 260);
			page.setRotation(degrees(rotation));
			drawViewText(page, pageFrame(page), `R${rotation}`, 30, 40, { font, size: 12, color: rgb(0, 0, 0) });
		}
		const pages = await viewPages(await doc.save());
		expect(pages.map((p) => [p.width, p.height])).toEqual([
			[180, 260],
			[260, 180],
			[180, 260],
			[260, 180],
		]);
		for (const [i, page] of pages.entries()) {
			expect(page.items).toMatchObject([{ str: `R${i * 90}`, x: 30, y: 40, angle: 0, size: 12 }]);
		}
	});

	it('turns text by an extra angle on the displayed page', async () => {
		const doc = await PDFDocument.create();
		const font = await doc.embedFont(StandardFonts.Helvetica);
		const page = doc.addPage([200, 300]);
		page.setRotation(degrees(90));
		drawViewText(page, pageFrame(page), 'Tilted', 50, 50, { font, size: 10, color: rgb(0, 0, 0) }, 45);
		const [view] = await viewPages(await doc.save());
		expect(view!.items[0]).toMatchObject({ x: 50, y: 50, angle: 45 });
	});
});
