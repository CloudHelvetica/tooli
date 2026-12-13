import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { describeRotation, normalizeAngle, rotatePdf, selectPages } from './logic';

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

	it('describes the rotation', () => {
		expect(describeRotation([0, 1, 2], 3, 90)).toBe('Turns all 3 pages by 90° clockwise.');
		expect(describeRotation([1], 3, 270)).toBe('Turns page 2 by 90° anticlockwise.');
		expect(describeRotation([0, 2], 3, 180)).toBe('Turns pages 1, 3 by 180°.');
	});

	it('adds to existing rotation and keeps the rest of the document', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([100, 200]);
		doc.addPage([100, 200]).setRotation(degrees(270));
		doc.addPage([100, 200]);
		doc.setTitle('Keep me');
		const out = await PDFDocument.load(await rotatePdf(await doc.save(), [0, 1], 90));
		expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0, 0]);
		expect(out.getTitle()).toBe('Keep me');
	});
});
