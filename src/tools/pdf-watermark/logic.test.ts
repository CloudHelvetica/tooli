import { degrees, PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { viewPages } from '~/lib/testing/pdfjs';
import {
	addWatermark,
	checkOptions,
	DEFAULTS,
	describeWatermark,
	describeWatermarkBatch,
	fitSize,
	placements,
	type WatermarkOptions,
} from './logic';

const opts = (changes: Partial<WatermarkOptions> = {}): WatermarkOptions => ({ ...DEFAULTS, ...changes });
const metrics = { width: 5, ascent: 0.7 };
const page = { width: 600, height: 800 };

describe('layout', () => {
	it('fits the text to the page, or uses the size asked for', () => {
		expect(fitSize(metrics, page, 0, 'center', 0)).toBeCloseTo(96);
		expect(fitSize(metrics, page, 90, 'center', 0)).toBeCloseTo(128);
		const diagonal = fitSize(metrics, page, 45, 'center', 0);
		expect(diagonal).toBeGreaterThan(96);
		expect(diagonal).toBeLessThan(128);
		expect(fitSize(metrics, page, 45, 'center', 30)).toBe(30);
		expect(fitSize(metrics, page, 45, 'tile', 0)).toBeCloseTo(600 / 16);
	});

	it('centres one copy on the page', () => {
		for (const angle of [0, 30, 45, 90, -45]) {
			const [origin] = placements(page, metrics, 20, angle, 'center');
			const a = (angle * Math.PI) / 180;
			const cx = origin!.x + 50 * Math.cos(a) - 7 * Math.sin(a);
			const cy = origin!.y + 50 * Math.sin(a) + 7 * Math.cos(a);
			expect(cx).toBeCloseTo(300);
			expect(cy).toBeCloseTo(400);
		}
	});

	it('tiles copies over the whole page', () => {
		const tiles = placements(page, metrics, 20, 45, 'tile');
		expect(tiles.length).toBeGreaterThan(10);
		// Every corner has a copy nearby.
		for (const [x, y] of [
			[0, 0],
			[600, 0],
			[0, 800],
			[600, 800],
		]) {
			const nearest = Math.min(...tiles.map((t) => Math.hypot(t.x - x!, t.y - y!)));
			expect(nearest).toBeLessThan(150);
		}
	});

	it('describes the result and rejects unusable options', () => {
		expect(describeWatermark(' Draft ', [0, 1], 2)).toBe('Adds “Draft” to all 2 pages.');
		expect(describeWatermark('Draft', [1], 3)).toBe('Adds “Draft” to page 2.');
		expect(describeWatermarkBatch(' Draft ', '', 3)).toBe('Adds “Draft” to every page of 3 PDFs.');
		expect(describeWatermarkBatch('Draft', ' 1-2 ', 4)).toBe('Adds “Draft” to pages 1-2 of each of 4 PDFs.');
		expect(() => checkOptions(opts({ text: '' }))).toThrow(/Enter the watermark/);
		expect(() => checkOptions(opts({ opacity: 0 }))).toThrow(/opacity/);
		expect(() => checkOptions(opts({ size: 2 }))).toThrow(/font size/);
		expect(() => checkOptions(opts({ angle: NaN }))).toThrow(/angle/);
	});
});

describe('addWatermark', () => {
	it('draws the turned, see-through text in the middle of each chosen page as displayed', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([600, 800]);
		doc.addPage([600, 800]).setRotation(degrees(90));
		doc.addPage([600, 800]);
		doc.setTitle('Keep me');
		const out = await addWatermark(
			await doc.save(),
			[0, 1],
			opts({ text: 'DRAFT', angle: 30, opacity: 0.25 }),
		);
		const view = await viewPages(out);
		expect(view.map((p) => p.items.map((i) => i.str))).toEqual([['DRAFT'], ['DRAFT'], []]);
		for (const p of view.slice(0, 2)) {
			const item = p.items[0]!;
			expect(item.angle).toBeCloseTo(30);
			const a = (30 * Math.PI) / 180;
			const midX = item.x + (item.width / 2) * Math.cos(a);
			const midY = item.y + (item.width / 2) * Math.sin(a);
			expect(Math.hypot(midX - p.width / 2, midY - p.height / 2)).toBeLessThan(item.size / 2);
		}
		const saved = await PDFDocument.load(out);
		expect(saved.getTitle()).toBe('Keep me');
		const states = saved.getPage(0).node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
		const alpha = states
			.values()
			.map((s) => (saved.context.lookup(s, PDFDict).get(PDFName.of('ca')) as PDFNumber).asNumber());
		expect(alpha).toEqual([0.25]);
	});

	it('tiles the text', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([600, 800]);
		const out = await addWatermark(await doc.save(), [0], opts({ text: 'COPY', layout: 'tile', size: 18 }));
		const [view] = await viewPages(out);
		// Copies that run off the page are cut at its edge.
		expect(view!.items.filter((i) => i.str === 'COPY').length).toBeGreaterThan(10);
		expect(view!.items.every((i) => 'COPY'.includes(i.str) && i.size === 18 && i.angle === 45)).toBe(true);
	});

	it('explains text the built-in fonts cannot draw', async () => {
		const doc = await PDFDocument.create();
		doc.addPage();
		await expect(addWatermark(await doc.save(), [0], opts({ text: 'Секретно' }))).rejects.toThrow(
			/^The watermark has characters/,
		);
	});
});
