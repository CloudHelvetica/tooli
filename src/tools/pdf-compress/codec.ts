/**
 * The page's image codec: the browser decodes and resizes images
 * (createImageBitmap) and encodes JPEGs (canvas). Browser only.
 */
import type { Bitmap, ImageCodec } from './logic';

interface Picture extends Bitmap {
	bitmap: ImageBitmap;
}

const OPTIONS = { resizeQuality: 'high', colorSpaceConversion: 'none', premultiplyAlpha: 'none' } as const;

/** Scale to the size asked, even in browsers that ignore createImageBitmap's resize options. */
function draw(picture: Picture): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
	const canvas = document.createElement('canvas');
	canvas.width = picture.width;
	canvas.height = picture.height;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error('Canvas is not available in this browser.');
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(picture.bitmap, 0, 0, picture.width, picture.height);
	return { canvas, ctx };
}

const release = (canvas: HTMLCanvasElement) => {
	canvas.width = canvas.height = 0;
};

export const canvasCodec: ImageCodec<Picture> = {
	async decodeJpeg(bytes, width, height) {
		try {
			const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
			const bitmap = await createImageBitmap(blob, { ...OPTIONS, resizeWidth: width, resizeHeight: height });
			return { bitmap, width, height };
		} catch {
			return null;
		}
	},

	async fromPixels(rgba, sourceWidth, sourceHeight, width, height) {
		const data = new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, sourceWidth, sourceHeight);
		const bitmap = await createImageBitmap(data, { ...OPTIONS, resizeWidth: width, resizeHeight: height });
		return { bitmap, width, height };
	},

	async encodeJpeg(picture, quality) {
		const { canvas } = draw(picture);
		try {
			const blob = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob(resolve, 'image/jpeg', quality / 100),
			);
			if (!blob || blob.type !== 'image/jpeg') throw new Error("This browser can't write JPEG images.");
			return new Uint8Array(await blob.arrayBuffer());
		} finally {
			release(canvas);
		}
	},

	async pixels(picture) {
		const { canvas, ctx } = draw(picture);
		try {
			return ctx.getImageData(0, 0, picture.width, picture.height).data;
		} finally {
			release(canvas);
		}
	},

	release(picture) {
		picture.bitmap.close();
	},
};
