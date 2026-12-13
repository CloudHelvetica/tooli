import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { describeTurns, normalizeAngle, pageAngles, rotatePdf, selectPages } from './logic';

describe('pdf-rotate', () => {
	it('normalises angles', () => {
		expect(normalizeAngle(0)).toBe(0);
		expect(normalizeAngle(450)).toBe(90);
		expect(normalizeAngle(-90)).toBe(270);
		expect(normalizeAngle(360)).toBe(0);
		expect(normalizeAngle(100)).toBe(90);
	});

	it('selects every page when the list is empty, otherwise unique sorted pages', () => {
		expect(selectPages('', 3)).toEqual([0, 1, 2]);
		expect(selectPages('3, 1, 1-2', 5)).toEqual([0, 1, 2]);
		expect(() => selectPages('9', 3)).toThrow(/doesn't exist/);
	});

	it('combines the chosen pages with single-page turns', () => {
		expect(pageAngles(3, [0, 1, 2], 90)).toEqual([90, 90, 90]);
		expect(pageAngles(4, [1, 2], 180, [90, 180, 0, 270])).toEqual([90, 0, 180, 270]);
		expect(pageAngles(2, [], 90, [-90, 450])).toEqual([270, 90]);
	});

	it('describes the rotation', () => {
		expect(describeTurns([90, 90, 90])).toBe('Turns all 3 pages by 90° clockwise.');
		expect(describeTurns([0, 270, 0])).toBe('Turns page 2 by 90° anticlockwise.');
		expect(describeTurns([180, 0, 180])).toBe('Turns pages 1, 3 by 180°.');
		expect(describeTurns([90, 90, 0, 180, 270])).toBe(
			'Turns pages 1–2 by 90° clockwise, page 4 by 180° and page 5 by 90° anticlockwise.',
		);
		expect(describeTurns([0, 0])).toMatch(/^Nothing to turn/);
	});

	it('adds to existing rotation and keeps the rest of the document', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([100, 200]);
		doc.addPage([100, 200]).setRotation(degrees(270));
		doc.addPage([100, 200]);
		doc.setTitle('Keep me');
		const out = await PDFDocument.load(await rotatePdf(await doc.save(), [90, 90, 0]));
		expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0, 0]);
		expect(out.getTitle()).toBe('Keep me');
	});

	it('turns each page by its own angle', async () => {
		const doc = await PDFDocument.create();
		for (let i = 0; i < 3; i++) doc.addPage([100, 200]);
		const out = await PDFDocument.load(await rotatePdf(await doc.save(), [180, 0, 270]));
		expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([180, 0, 270]);
	});
});
