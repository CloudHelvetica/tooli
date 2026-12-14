/**
 * Reads an image file's pixels for the QR code reader, scaled down if it is very large so that
 * decoding stays quick. Browser only (createImageBitmap and canvas).
 */

const MAX_SIDE = 2000;

export async function imagePixels(
	file: Blob,
): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(file);
	} catch {
		throw new Error('This image couldn’t be opened. Try a PNG or JPEG screenshot of the QR code.');
	}
	const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
	const width = Math.max(1, Math.round(bitmap.width * scale));
	const height = Math.max(1, Math.round(bitmap.height * scale));
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error('Canvas is not available in this browser.');
	// Transparent areas become white, as QR codes are dark on light.
	ctx.fillStyle = '#fff';
	ctx.fillRect(0, 0, width, height);
	ctx.drawImage(bitmap, 0, 0, width, height);
	bitmap.close();
	const { data } = ctx.getImageData(0, 0, width, height);
	canvas.width = canvas.height = 0;
	return { data, width, height };
}
