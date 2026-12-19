/**
 * Browser-only parts: decoding and encoding JPEGs with the canvas, and the "as images" mode that
 * renders each page with PDF.js and rebuilds the PDF from grey pictures.
 */
import { closePdf, openPdf, renderPage, canvasToBlob, releaseCanvas } from '~/lib/pdf-render';
import { createPdf } from '~/lib/pdf';
import type { GrayCodec } from './logic';

export const canvasGrayCodec: GrayCodec = {
	async decodeJpeg(bytes) {
		try {
			const bitmap = await createImageBitmap(
				new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
				{
					colorSpaceConversion: 'none',
				},
			);
			const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
			ctx.drawImage(bitmap, 0, 0);
			bitmap.close();
			return {
				rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
				width: canvas.width,
				height: canvas.height,
			};
		} catch {
			return null;
		}
	},
	async encodeGrayJpeg(gray, width, height, quality) {
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d')!;
		const data = ctx.createImageData(width, height);
		for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
			data.data[i] = data.data[i + 1] = data.data[i + 2] = gray[p]!;
			data.data[i + 3] = 255;
		}
		ctx.putImageData(data, 0, 0);
		const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 });
		return new Uint8Array(await blob.arrayBuffer());
	},
};

/** Grey (or black and white, with `threshold`) pixels of a canvas, in place. */
export function grayCanvas(canvas: HTMLCanvasElement, threshold: number | null): void {
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
	const d = image.data;
	for (let i = 0; i < d.length; i += 4) {
		let v = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
		if (threshold !== null) v = v >= threshold ? 255 : 0;
		d[i] = d[i + 1] = d[i + 2] = v;
	}
	ctx.putImageData(image, 0, 0);
}

/** Rebuild the PDF from grey page images at `dpi`. */
export async function rasterGray(
	bytes: Uint8Array,
	dpi: number,
	threshold: number | null,
	onPage: (done: number, total: number) => void,
): Promise<Uint8Array> {
	const source = await openPdf(bytes);
	try {
		const out = await createPdf();
		for (let i = 0; i < source.numPages; i++) {
			onPage(i, source.numPages);
			const page = await renderPage(source, i, { scale: dpi / 72 });
			grayCanvas(page.canvas, threshold);
			// Pure black and white compresses far better losslessly; grey photos as JPEG.
			const type = threshold !== null ? 'image/png' : 'image/jpeg';
			const blob = await canvasToBlob(page.canvas, type, 0.85);
			releaseCanvas(page.canvas);
			const data = new Uint8Array(await blob.arrayBuffer());
			const image = type === 'image/png' ? await out.embedPng(data) : await out.embedJpg(data);
			const p = out.addPage([page.width, page.height]);
			p.drawImage(image, { x: 0, y: 0, width: page.width, height: page.height });
		}
		onPage(source.numPages, source.numPages);
		return await out.save({ useObjectStreams: true });
	} finally {
		await closePdf(source);
	}
}
