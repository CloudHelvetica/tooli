/** Pre- and post-processing for the U²-Net background model. Pure: no DOM. */

/** The model's input is a 320 × 320 image. */
export const MODEL_SIZE = 320;

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/**
 * RGBA pixels of a MODEL_SIZE × MODEL_SIZE image → the model's input: planar RGB, scaled so the
 * brightest value is 1, then normalised with ImageNet's mean and deviation (as rembg does).
 */
export function toModelInput(rgba: ArrayLike<number>, size = MODEL_SIZE): Float32Array {
	const pixels = size * size;
	if (rgba.length !== pixels * 4) throw new Error(`Expected ${pixels * 4} values, got ${rgba.length}.`);
	let max = 0;
	for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3 && rgba[i] > max) max = rgba[i];
	const scale = max > 0 ? 1 / max : 1;
	const out = new Float32Array(pixels * 3);
	for (let p = 0; p < pixels; p++) {
		for (let c = 0; c < 3; c++) out[c * pixels + p] = (rgba[p * 4 + c] * scale - MEAN[c]) / STD[c];
	}
	return out;
}

/** The model's output → alpha values 0–255, stretched so the weakest prediction is 0 and the strongest 255. */
export function toMask(prediction: ArrayLike<number>): Uint8ClampedArray {
	let min = Infinity;
	let max = -Infinity;
	for (let i = 0; i < prediction.length; i++) {
		if (prediction[i] < min) min = prediction[i];
		if (prediction[i] > max) max = prediction[i];
	}
	const range = max - min || 1;
	const mask = new Uint8ClampedArray(prediction.length);
	for (let i = 0; i < prediction.length; i++) mask[i] = Math.round(((prediction[i] - min) / range) * 255);
	return mask;
}

/**
 * Sharpen or soften a mask's edge. `amount` from −1 (soft, keeps faint areas) to 1 (hard cut-out);
 * 0 leaves it as it is.
 */
export function adjustMask(mask: Uint8ClampedArray, amount: number): Uint8ClampedArray {
	if (amount === 0) return mask;
	const out = new Uint8ClampedArray(mask.length);
	// A logistic curve around the midpoint, steeper for positive amounts.
	const steepness = amount > 0 ? 1 + amount * 14 : 1 / (1 - amount * 2.5);
	const lift = amount < 0 ? -amount * 0.25 : 0;
	for (let i = 0; i < mask.length; i++) {
		const x = mask[i] / 255 + lift;
		const y = 1 / (1 + Math.exp(-steepness * 8 * (x - 0.5)));
		const y0 = 1 / (1 + Math.exp(steepness * 4));
		const y1 = 1 / (1 + Math.exp(-steepness * 4));
		out[i] = Math.round(((y - y0) / (y1 - y0)) * 255);
	}
	return out;
}

/** Share of the image (0–1) the mask keeps, counting partly kept pixels in part. */
export function maskCoverage(mask: ArrayLike<number>): number {
	let sum = 0;
	for (let i = 0; i < mask.length; i++) sum += mask[i];
	return mask.length ? sum / (mask.length * 255) : 0;
}

/** The smallest rectangle holding every pixel the mask keeps (alpha above `threshold`). */
export function maskBounds(
	mask: ArrayLike<number>,
	width: number,
	height: number,
	threshold = 16,
): { x: number; y: number; width: number; height: number } | null {
	let minX = width;
	let minY = height;
	let maxX = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (mask[y * width + x] > threshold) {
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
