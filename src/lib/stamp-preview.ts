/**
 * Live preview for tools that draw on pages (page numbers, watermarks): copy
 * one page into a new PDF, let the tool draw on it with the same code that
 * makes the download, and render the result with pdf.js. Browser only.
 */
import type { PDFDocument } from 'pdf-lib';
import { createPdf } from './pdf';
import { closePdf, openPdf, renderPage } from './pdf-render';

/** Draws on page 0 of `doc` (a one-page copy of the page being previewed). */
export type Stamp = (doc: PDFDocument) => Promise<void>;

export class StampPreview {
	private generation = 0;

	/**
	 * @param canvas where the page is drawn
	 * @param size longest side of the preview in CSS pixels
	 */
	constructor(
		private readonly canvas: HTMLCanvasElement,
		private readonly size: number,
	) {}

	/**
	 * Show page `index` of `source` with `stamp` applied. Resolves once drawn, or
	 * early when a newer call replaces this one. Throws the stamp's error.
	 */
	async show(source: PDFDocument, index: number, stamp: Stamp): Promise<void> {
		const mine = ++this.generation;
		const doc = await createPdf();
		const [page] = await doc.copyPages(source, [index]);
		doc.addPage(page);
		await stamp(doc);
		const bytes = await doc.save();
		if (mine !== this.generation) return;
		const rendered = await openPdf(bytes);
		try {
			if (mine !== this.generation) return;
			const first = await rendered.getPage(1);
			const { width, height } = first.getViewport({ scale: 1 });
			const ratio = Math.min(window.devicePixelRatio || 1, 2);
			// Draw off-screen, then copy, so the visible preview never flashes blank.
			const off = document.createElement('canvas');
			await renderPage(rendered, 0, { scale: (this.size * ratio) / Math.max(width, height), canvas: off });
			if (mine !== this.generation) return;
			this.canvas.width = off.width;
			this.canvas.height = off.height;
			this.canvas.style.width = `${off.width / ratio}px`;
			this.canvas.getContext('2d')!.drawImage(off, 0, 0);
			off.width = 0;
			off.height = 0;
		} finally {
			void closePdf(rendered);
		}
	}

	/** Forget pending previews (e.g. when another file is opened). */
	cancel(): void {
		this.generation++;
	}
}
