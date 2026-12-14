/**
 * Read PDFs the way a viewer sees them, for tests: pdf.js's Node build lays
 * out the text of each page as displayed (after /Rotate and the CropBox).
 */

export interface ViewTextItem {
	str: string;
	/** Start of the baseline, in points from the displayed page's bottom-left corner. */
	x: number;
	y: number;
	/** Direction of the baseline on the displayed page, anticlockwise in degrees (0 = upright). */
	angle: number;
	/** Font size as displayed. */
	size: number;
	/** Length of the text along its baseline, in points. */
	width: number;
}

export interface ViewPage {
	width: number;
	height: number;
	items: ViewTextItem[];
	/** All text, items joined with spaces and lines with newlines (as pdf.js marks them). */
	text: string;
}

type PdfJs = typeof import('pdfjs-dist');
let library: Promise<PdfJs> | undefined;

const load = () => (library ??= import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as Promise<PdfJs>);

const round = (n: number) => Math.round(n * 100) / 100;

/** Every page's displayed size and text. */
export async function viewPages(bytes: Uint8Array): Promise<ViewPage[]> {
	const pdfjs = await load();
	const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false }).promise;
	try {
		const out: ViewPage[] = [];
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const viewport = page.getViewport({ scale: 1 });
			const content = await page.getTextContent();
			const items: ViewTextItem[] = [];
			let text = '';
			for (const item of content.items) {
				if (!('str' in item)) continue;
				text += item.str + (item.hasEOL ? '\n' : '');
				if (!item.str.trim()) continue;
				const [a, b, , , e, f] = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
				let angle = round((Math.atan2(-b!, a!) * 180) / Math.PI);
				if (angle < 0) angle += 360;
				items.push({
					str: item.str,
					x: round(e!),
					y: round(viewport.height - f!),
					angle: angle === 360 || angle === 0 ? 0 : angle,
					size: round(Math.hypot(a!, b!)),
					width: round(item.width),
				});
			}
			out.push({ width: round(viewport.width), height: round(viewport.height), items, text });
		}
		return out;
	} finally {
		await doc.loadingTask.destroy();
	}
}

export interface RawTextPage {
	/** pdf.js text items, marked-content markers left out. */
	items: { str: string; transform: number[]; width: number; height: number; hasEOL: boolean }[];
	/** User space → displayed page, points from the top left. */
	toView: (x: number, y: number) => number[];
}

/** pdf.js's own text items for every page, as the browser tools receive them. */
export async function rawTextPages(bytes: Uint8Array): Promise<RawTextPage[]> {
	const pdfjs = await load();
	const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false }).promise;
	try {
		const out: RawTextPage[] = [];
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const viewport = page.getViewport({ scale: 1 });
			const content = await page.getTextContent();
			out.push({
				items: content.items.filter((item) => 'str' in item),
				toView: (x, y) => viewport.convertToViewportPoint(x, y),
			});
		}
		return out;
	} finally {
		await doc.loadingTask.destroy();
	}
}

/** Open a PDF with pdf.js's Node build, run `fn` on the document and close it again. */
export async function withPdfJs<T>(
	bytes: Uint8Array,
	fn: (doc: import('pdfjs-dist').PDFDocumentProxy) => Promise<T>,
): Promise<T> {
	const pdfjs = await load();
	const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, useSystemFonts: false }).promise;
	try {
		return await fn(doc);
	} finally {
		await doc.loadingTask.destroy();
	}
}
