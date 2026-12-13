/**
 * Encoding images with the browser's own codecs (canvas → JPEG, WebP or PNG). Re-encoding keeps
 * only pixels: EXIF, GPS location and other metadata never reach the output.
 */

export type OutputFormat = 'jpeg' | 'webp' | 'png';

export const FORMATS: Record<OutputFormat, { mime: string; ext: string; label: string; lossy: boolean }> = {
	jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG', lossy: true },
	webp: { mime: 'image/webp', ext: 'webp', label: 'WebP', lossy: true },
	png: { mime: 'image/png', ext: 'png', label: 'PNG', lossy: false },
};

/** Quality slider (1–100) → the 0–1 value canvas encoders take. */
export function encoderQuality(percent: number): number {
	if (!Number.isFinite(percent)) return 0.8;
	return Math.min(100, Math.max(1, Math.round(percent))) / 100;
}

/** Encode a canvas. Throws a readable error if the browser can't write the format. */
export async function encodeCanvas(
	canvas: HTMLCanvasElement,
	format: OutputFormat,
	qualityPercent: number,
): Promise<Blob> {
	const { mime, label, lossy } = FORMATS[format];
	const blob = await new Promise<Blob | null>((resolve) =>
		canvas.toBlob(resolve, mime, lossy ? encoderQuality(qualityPercent) : undefined),
	);
	if (!blob)
		throw new Error('The browser could not encode this image. It may be too large — try a max width.');
	if (blob.type !== mime) throw new Error(`This browser can't save ${label} images. Choose another format.`);
	return blob;
}

/**
 * Draw `source` at `width` × `height` and encode it. JPEG has no transparency, so transparent
 * areas become white rather than black.
 */
export async function encodeImage(
	source: CanvasImageSource,
	width: number,
	height: number,
	format: OutputFormat,
	qualityPercent: number,
): Promise<Blob> {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Canvas is not available in this browser.');
	if (format === 'jpeg') {
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, width, height);
	}
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(source, 0, 0, width, height);
	try {
		return await encodeCanvas(canvas, format, qualityPercent);
	} finally {
		canvas.width = canvas.height = 0; // release the pixel buffer now
	}
}
