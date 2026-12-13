/**
 * Render PDF pages in the browser with pdf.js. The library (~400 KB plus a
 * 1.3 MB worker) loads on first use, so only pages that draw PDFs pay for it.
 *
 * Fonts, character maps and image decoders come from our own copies under
 * /vendor/pdfjs/ (see astro.config.ts), so rendering works offline and never
 * contacts another site. PDF JavaScript is never run: pdf.js only executes it
 * in its viewer's scripting sandbox, which we don't load.
 */
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { TextItem, TextStyle } from 'pdfjs-dist/types/src/display/api';
import { INVALID_MESSAGE } from './pdf-pages';
import { url } from './url';

export type { PDFDocumentProxy, PDFPageProxy, TextItem, TextStyle };

export const PASSWORD_MESSAGE = "This PDF is password-protected, so it can't be opened here.";

type PdfJs = typeof import('pdfjs-dist');
let library: Promise<PdfJs> | undefined;

/** Load pdf.js and point it at its worker. Safe to call repeatedly. */
export function loadPdfJs(): Promise<PdfJs> {
	library ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(
		([pdfjs, worker]) => {
			pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
			return pdfjs;
		},
	);
	return library;
}

/** Absolute URL of one of our vendored pdf.js data folders (the worker resolves URLs itself). */
const vendor = (folder: string) => new URL(url(`/vendor/pdfjs/${folder}/`), location.href).href;

/**
 * Open a PDF for rendering. pdf.js takes ownership of the buffer it is given,
 * so this passes a copy and `bytes` stays usable. Throws an Error with a
 * readable message for password-protected or broken files.
 */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
	const pdfjs = await loadPdfJs();
	const task = pdfjs.getDocument({
		data: bytes.slice(),
		cMapUrl: vendor('cmaps'),
		cMapPacked: true,
		standardFontDataUrl: vendor('standard_fonts'),
		wasmUrl: vendor('wasm'),
		iccUrl: vendor('iccs'),
		// Draw fonts that aren't embedded with pdf.js's bundled ones rather than whatever
		// the device has installed, so a page looks the same everywhere.
		useSystemFonts: false,
		// The whole file is already in memory: no range requests or streaming.
		disableRange: true,
		disableStream: true,
		disableAutoFetch: true,
		enableXfa: false,
		verbosity: pdfjs.VerbosityLevel.ERRORS,
	});
	try {
		const doc = await task.promise;
		if (doc.numPages === 0) {
			await closePdf(doc);
			throw new Error('This PDF has no pages.');
		}
		return doc;
	} catch (err) {
		await task.destroy();
		const name = (err as { name?: string })?.name;
		if (name === 'PasswordException') throw new Error(PASSWORD_MESSAGE);
		if (err instanceof Error && err.message === 'This PDF has no pages.') throw err;
		throw new Error(INVALID_MESSAGE);
	}
}

/** Free a document opened with `openPdf` (its worker data, fonts and pages). */
export function closePdf(doc: PDFDocumentProxy): Promise<void> {
	return doc.loadingTask.destroy();
}

/** Most pixels a rendered page may have: 4096², the canvas limit of Safari on iPhone and iPad. */
export const MAX_PIXELS = 4096 * 4096;
/** Longest side a canvas may have in any current browser. */
export const MAX_SIDE = 16384;

/**
 * The scale to render a `width` × `height` point page at: `scale`, or less if
 * the result would exceed the pixel limits. Pure.
 */
export function fitScale(
	width: number,
	height: number,
	scale: number,
	limits: { maxPixels?: number; maxSide?: number } = {},
): number {
	const { maxPixels = MAX_PIXELS, maxSide = MAX_SIDE } = limits;
	if (width <= 0 || height <= 0) return scale;
	const byArea = Math.sqrt(maxPixels / (width * height));
	const bySide = maxSide / Math.max(width, height);
	// Shave a little so rounding the canvas size up can't cross the limit.
	return Math.min(scale, byArea * 0.999, bySide * 0.999);
}

export interface RenderOptions {
	/** CSS pixels per PDF point (1 = 72 DPI). Lowered automatically to stay within MAX_PIXELS. */
	scale: number;
	/** Extra clockwise rotation on top of the page's own, in degrees. */
	rotation?: number;
	/** Canvas to draw into; a new one is created otherwise. */
	canvas?: HTMLCanvasElement;
	/** Called with the render task, e.g. to cancel it. */
	onTask?: (task: RenderTask) => void;
}

export interface RenderedPage {
	canvas: HTMLCanvasElement;
	/** The scale actually used (lower than asked when the page was too big). */
	scale: number;
	/** Page size in points as displayed (after rotation). */
	width: number;
	height: number;
}

/** Draw page `index` (0-based) onto a canvas, white background, annotations and form fields included. */
export async function renderPage(
	doc: PDFDocumentProxy,
	index: number,
	options: RenderOptions,
): Promise<RenderedPage> {
	const pdfjs = await loadPdfJs();
	const page = await doc.getPage(index + 1);
	try {
		const rotation = (((page.rotate + (options.rotation ?? 0)) % 360) + 360) % 360;
		const base = page.getViewport({ scale: 1, rotation });
		const scale = fitScale(base.width, base.height, options.scale);
		const viewport = page.getViewport({ scale, rotation });
		const canvas = options.canvas ?? document.createElement('canvas');
		canvas.width = Math.max(1, Math.ceil(viewport.width));
		canvas.height = Math.max(1, Math.ceil(viewport.height));
		const task = page.render({
			canvas,
			viewport,
			annotationMode: pdfjs.AnnotationMode.ENABLE,
			background: '#ffffff',
		});
		options.onTask?.(task);
		await task.promise;
		return { canvas, scale, width: base.width, height: base.height };
	} finally {
		// Free the page's decoded images and fonts; it is fetched again if needed.
		page.cleanup();
	}
}

/** Encode a canvas. `quality` (0–1) applies to JPEG and WebP. */
export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => {
				if (blob && blob.type === type) resolve(blob);
				else reject(new Error(`This browser can't save ${type.replace('image/', '').toUpperCase()} images.`));
			},
			type,
			quality,
		);
	});
}

/** Release a canvas's pixel memory right away instead of waiting for garbage collection. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
	canvas.width = 0;
	canvas.height = 0;
}

export interface PageSize {
	/** Points, as displayed (after the page's own rotation). */
	width: number;
	height: number;
	/** The page's own rotation: 0, 90, 180 or 270. */
	rotate: number;
}

/** The displayed size of every page, without rendering anything. */
export async function pageSizes(doc: PDFDocumentProxy): Promise<PageSize[]> {
	const sizes: PageSize[] = [];
	for (let i = 1; i <= doc.numPages; i++) {
		const page = await doc.getPage(i);
		const { width, height } = page.getViewport({ scale: 1 });
		sizes.push({ width, height, rotate: page.rotate });
	}
	return sizes;
}

export interface PageText {
	/** Text runs; marked-content markers are left out. */
	items: TextItem[];
	/** Font information by `item.fontName` (e.g. `fontFamily`: "sans-serif"). */
	styles: Record<string, TextStyle>;
	/** Map a point in PDF user space to the page as displayed, in points from the top left. */
	toView: (x: number, y: number) => number[];
	/** Page size in points as displayed. */
	width: number;
	height: number;
}

/** The text on page `index` (0-based) with what's needed to locate it on the displayed page. */
export async function pageText(doc: PDFDocumentProxy, index: number): Promise<PageText> {
	const page = await doc.getPage(index + 1);
	try {
		const viewport = page.getViewport({ scale: 1 });
		const content = await page.getTextContent();
		return {
			items: content.items.filter((item): item is TextItem => 'str' in item),
			styles: content.styles,
			toView: (x, y) => viewport.convertToViewportPoint(x, y),
			width: viewport.width,
			height: viewport.height,
		};
	} finally {
		page.cleanup();
	}
}

export interface PreviewOptions {
	/** Longest side of the preview in CSS pixels; multiplied by the screen's pixel ratio (max 2). */
	size: number;
	/** Start rendering this far before an image scrolls into view. */
	margin?: string;
}

/**
 * Lazily renders page previews into <img> elements as they come near the
 * viewport, one page at a time. Each preview is kept as a small JPEG blob
 * rather than a canvas, so a long document doesn't hold hundreds of bitmaps.
 */
export class PagePreviews {
	private readonly observer: IntersectionObserver;
	private readonly targets = new Map<Element, number>();
	private readonly queue: { img: HTMLImageElement; index: number }[] = [];
	private readonly urls: string[] = [];
	private readonly canvas = document.createElement('canvas');
	private running = false;
	private destroyed = false;

	constructor(
		private readonly doc: PDFDocumentProxy,
		private readonly options: PreviewOptions,
	) {
		this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
			rootMargin: options.margin ?? '300px',
		});
	}

	/** Render page `index` (0-based) into `img` once it nears the viewport. */
	observe(img: HTMLImageElement, index: number): void {
		this.targets.set(img, index);
		this.observer.observe(img);
	}

	/** Stop rendering and free every preview. Call before showing another document. */
	destroy(): void {
		this.destroyed = true;
		this.observer.disconnect();
		this.queue.length = 0;
		for (const href of this.urls) URL.revokeObjectURL(href);
		releaseCanvas(this.canvas);
	}

	private onIntersect(entries: IntersectionObserverEntry[]): void {
		for (const entry of entries) {
			if (!entry.isIntersecting) continue;
			const index = this.targets.get(entry.target);
			if (index === undefined) continue;
			this.observer.unobserve(entry.target);
			this.targets.delete(entry.target);
			this.queue.push({ img: entry.target as HTMLImageElement, index });
		}
		void this.pump();
	}

	private async pump(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			while (this.queue.length && !this.destroyed) {
				const { img, index } = this.queue.shift()!;
				try {
					const page = await this.doc.getPage(index + 1);
					const { width, height } = page.getViewport({ scale: 1 });
					const pixels = this.options.size * Math.min(window.devicePixelRatio || 1, 2);
					const { canvas } = await renderPage(this.doc, index, {
						scale: pixels / Math.max(width, height),
						canvas: this.canvas,
					});
					const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
					if (this.destroyed) return;
					const href = URL.createObjectURL(blob);
					this.urls.push(href);
					img.src = href;
					img.dataset.rendered = '';
				} catch {
					if (this.destroyed) return;
					img.dataset.failed = '';
				}
			}
		} finally {
			this.running = false;
		}
	}
}
