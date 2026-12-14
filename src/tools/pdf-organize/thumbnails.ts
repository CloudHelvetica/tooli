/**
 * Page thumbnails for the organiser. Pages render lazily as they come near
 * the viewport, one at a time, and each page renders once however many
 * copies of it are on screen. Browser only.
 */
import { canvasToBlob, closePdf, releaseCanvas, renderPage, type PDFDocumentProxy } from '~/lib/pdf-render';

export class Thumbnails {
	private readonly docs = new Map<number, PDFDocumentProxy>();
	private readonly urls = new Map<string, string>();
	/** Images waiting for a page, by page key. */
	private readonly waiting = new Map<string, Set<HTMLImageElement>>();
	private readonly watched = new Map<Element, string>();
	private readonly queue: string[] = [];
	private readonly observer: IntersectionObserver;
	private readonly canvas = document.createElement('canvas');
	private running = false;
	private destroyed = false;

	/** `size`: longest side in CSS pixels. */
	constructor(private readonly size: number) {
		this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), { rootMargin: '400px' });
	}

	addDocument(file: number, doc: PDFDocumentProxy): void {
		this.docs.set(file, doc);
	}

	/** Show page `page` (0-based) of file `file` in `img` once it nears the viewport. */
	show(img: HTMLImageElement, file: number, page: number): void {
		const key = `${file}:${page}`;
		const url = this.urls.get(key);
		if (url) {
			img.src = url;
			return;
		}
		this.watched.set(img, key);
		this.observer.observe(img);
	}

	/** Stop waiting to fill `img` (its page was removed). */
	forget(img: HTMLImageElement): void {
		this.observer.unobserve(img);
		const key = this.watched.get(img);
		this.watched.delete(img);
		if (key) this.waiting.get(key)?.delete(img);
	}

	/** Close every document and free every thumbnail. */
	destroy(): void {
		this.destroyed = true;
		this.observer.disconnect();
		this.queue.length = 0;
		for (const url of this.urls.values()) URL.revokeObjectURL(url);
		for (const doc of this.docs.values()) void closePdf(doc);
		releaseCanvas(this.canvas);
	}

	private onIntersect(entries: IntersectionObserverEntry[]): void {
		for (const entry of entries) {
			if (!entry.isIntersecting) continue;
			const img = entry.target as HTMLImageElement;
			const key = this.watched.get(img);
			if (!key) continue;
			this.observer.unobserve(img);
			this.watched.delete(img);
			const url = this.urls.get(key);
			if (url) {
				img.src = url;
				continue;
			}
			const list = this.waiting.get(key) ?? new Set();
			list.add(img);
			this.waiting.set(key, list);
			if (!this.queue.includes(key)) this.queue.push(key);
		}
		void this.pump();
	}

	private async pump(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			while (this.queue.length && !this.destroyed) {
				const key = this.queue.shift()!;
				const images = this.waiting.get(key);
				this.waiting.delete(key);
				if (!images?.size) continue;
				const [file, page] = key.split(':').map(Number) as [number, number];
				const doc = this.docs.get(file);
				try {
					if (!doc) throw new Error('No document');
					const pdfPage = await doc.getPage(page + 1);
					const { width, height } = pdfPage.getViewport({ scale: 1 });
					const pixels = this.size * Math.min(window.devicePixelRatio || 1, 2);
					const { canvas } = await renderPage(doc, page, {
						scale: pixels / Math.max(width, height),
						canvas: this.canvas,
					});
					const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
					if (this.destroyed) return;
					const url = URL.createObjectURL(blob);
					this.urls.set(key, url);
					for (const img of images) img.src = url;
				} catch {
					if (this.destroyed) return;
					for (const img of images) img.dataset.failed = '';
				}
			}
		} finally {
			this.running = false;
		}
	}
}
