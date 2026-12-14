/**
 * Pixels for the OCR engine: images decoded by the browser (HEIC by the bundled decoder) and
 * turned into grey PGM images with `toPgm`. Browser only.
 */
import { readBytes, toBlob } from '~/lib/files';
import { decodeHeic } from '~/lib/heic';
import { isHeic } from '~/lib/heif';
import { fitScale, releaseCanvas } from '~/lib/pdf-render';
import { toPgm } from './logic';

/** Grey pixels of everything drawn on a canvas. */
export function canvasToPgm(canvas: HTMLCanvasElement): Uint8Array {
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error('Canvas is not available in this browser.');
	const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
	return toPgm(data, canvas.width, canvas.height);
}

/** Decode with the browser's codecs, the bundled HEIC decoder, or (SVG) an <img>. */
async function decode(
	bytes: Uint8Array,
	onStatus: (status: string) => void,
): Promise<CanvasImageSource & { width: number; height: number }> {
	const blob = toBlob(bytes, '');
	try {
		return await createImageBitmap(blob);
	} catch {
		// fall through
	}
	if (isHeic(bytes.subarray(0, 256))) {
		onStatus('Decoding HEIC…');
		return decodeHeic(bytes);
	}
	const url = URL.createObjectURL(blob);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		if (!img.naturalWidth || !img.naturalHeight) throw new Error('no size');
		img.width = img.naturalWidth;
		img.height = img.naturalHeight;
		return img;
	} catch {
		throw new Error("this browser can't open this kind of file as an image.");
	} finally {
		URL.revokeObjectURL(url);
	}
}

/**
 * Re-encode an image pdf-lib can't embed (WebP, GIF, HEIC, AVIF, BMP, SVG…) as a JPEG on
 * white, the way it is displayed.
 */
export async function toJpeg(bytes: Uint8Array, onStatus: (status: string) => void): Promise<Uint8Array> {
	const image = await decode(bytes, onStatus);
	const canvas = document.createElement('canvas');
	canvas.width = image.width;
	canvas.height = image.height;
	try {
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('Canvas is not available in this browser.');
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(image, 0, 0);
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
		if (!blob) throw new Error('the browser could not convert it (it may be too large).');
		return readBytes(blob);
	} finally {
		if ('close' in image) image.close();
		releaseCanvas(canvas);
	}
}

/** Size of a JPEG or PNG as displayed (EXIF orientation applied). */
export async function imageSize(bytes: Uint8Array): Promise<{ width: number; height: number }> {
	const bitmap = await createImageBitmap(toBlob(bytes, ''));
	const size = { width: bitmap.width, height: bitmap.height };
	bitmap.close();
	return size;
}

/**
 * A JPEG or PNG as a grey PGM image the way it is displayed, flattened onto white, at `size`
 * times its size or less if that is bigger than a canvas may be. `scale` is the size it was
 * drawn at.
 */
export async function imageToPgm(
	bytes: Uint8Array,
	width: number,
	height: number,
	size = 1,
): Promise<{ pgm: Uint8Array; scale: number }> {
	const scale = fitScale(width, height, size);
	const w = Math.max(1, Math.round(width * scale));
	const h = Math.max(1, Math.round(height * scale));
	const bitmap = await createImageBitmap(toBlob(bytes, ''), {
		resizeWidth: w,
		resizeHeight: h,
		resizeQuality: 'high',
	});
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	try {
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error('Canvas is not available in this browser.');
		ctx.drawImage(bitmap, 0, 0, w, h);
		return { pgm: canvasToPgm(canvas), scale: w / width };
	} finally {
		bitmap.close();
		releaseCanvas(canvas);
	}
}
