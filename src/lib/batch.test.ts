import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { addWatermark, DEFAULTS } from '~/tools/pdf-watermark/logic';
import { describeBatch, runBatch, zipFiles } from './batch';
import { viewPages } from './testing/pdfjs';
import { bytesSource, extract, readZip } from './unzip';

async function pdf(pages: number): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let i = 0; i < pages; i++) doc.addPage([300, 400]);
	return doc.save();
}

describe('runBatch', () => {
	it('keeps going after a failure and keeps every outcome in order', async () => {
		const seen: string[] = [];
		const outcomes = await runBatch(
			[1, 2, 3],
			async (n) => {
				if (n === 2) throw new Error('Two is not allowed.');
				return n * 10;
			},
			{
				onStart: (i) => seen.push(`start ${i}`),
				onDone: (i, outcome) => seen.push(`done ${i} ${outcome.ok}`),
			},
		);
		expect(outcomes).toEqual([
			{ ok: true, value: 10 },
			{ ok: false, error: 'Two is not allowed.' },
			{ ok: true, value: 30 },
		]);
		expect(seen).toEqual(['start 0', 'done 0 true', 'start 1', 'done 1 false', 'start 2', 'done 2 true']);
	});

	it('runs one file at a time', async () => {
		let running = 0;
		let most = 0;
		await runBatch([1, 2, 3], async () => {
			most = Math.max(most, ++running);
			await new Promise((resolve) => setTimeout(resolve, 5));
			running--;
		});
		expect(most).toBe(1);
	});

	it('stops when asked, returning what was done', async () => {
		let stop = false;
		const outcomes = await runBatch(
			[1, 2, 3],
			async (n) => {
				if (n === 2) stop = true;
				return n;
			},
			{ stopped: () => stop },
		);
		expect(outcomes).toHaveLength(2);
	});

	it('watermarks several PDFs, reporting a broken one without losing the others', async () => {
		const inputs = [
			{ name: 'a.pdf', bytes: await pdf(2) },
			{ name: 'broken.pdf', bytes: new TextEncoder().encode('%PDF-1.7 not really') },
			{ name: 'a.pdf', bytes: await pdf(1) },
		];
		const outcomes = await runBatch(inputs, (input) =>
			addWatermark(input.bytes, [0], { ...DEFAULTS, text: 'DRAFT' }),
		);
		expect(outcomes.map((o) => o.ok)).toEqual([true, false, true]);
		expect(outcomes[1]).toEqual({ ok: false, error: "This doesn't look like a valid PDF." });

		const files = outcomes.flatMap((o, i) => (o.ok ? [{ name: inputs[i]!.name, data: o.value }] : []));
		const zip = zipFiles(files);
		const archive = await readZip(bytesSource(zip));
		expect(archive.items.map((item) => item.name)).toEqual(['a.pdf', 'a (2).pdf']);
		const source = bytesSource(zip);
		const pages = await Promise.all(
			archive.items.map(async (item) => viewPages(await extract(source, item))),
		);
		expect(pages.map((doc) => doc.length)).toEqual([2, 1]);
		expect(pages[0]![0]!.text).toContain('DRAFT');
		expect(pages[0]![1]!.text).not.toContain('DRAFT');
		expect(pages[1]![0]!.text).toContain('DRAFT');
	});
});

describe('describeBatch', () => {
	it('totals sizes and counts failures', () => {
		expect(
			describeBatch({
				files: 3,
				sizes: [
					{ before: 2048, after: 1024 },
					{ before: 2048, after: 1024 },
				],
				failed: 1,
			}),
		).toBe("3 PDFs · 4.0 KB → 2.0 KB (−50%) · 1 couldn't be processed");
		expect(describeBatch({ files: 1, sizes: [], failed: 0 })).toBe('1 PDF');
		expect(
			describeBatch(
				{ files: 2, sizes: [{ before: 100, after: 50 }], failed: 0, skipped: 1 },
				'PDF',
				'already small',
			),
		).toBe('2 PDFs · 100 B → 50 B (−50%) · 1 already small');
	});
});
