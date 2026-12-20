/**
 * Pre- and post-processing for the background model (IS-Net), and the refinement that turns its
 * 1024 × 1024 prediction into a full-resolution cut-out. Pure: no DOM.
 */

/** The model's input is a 1024 × 1024 image. */
export const MODEL_SIZE = 1024;

/**
 * RGBA pixels of a size × size image → the model's input: planar RGB, scaled so the brightest
 * value is 1, then shifted by IS-Net's mean of 0.5 (its deviation is 1), as rembg does.
 */
export function toModelInput(rgba: ArrayLike<number>, size = MODEL_SIZE): Float32Array {
	const pixels = size * size;
	if (rgba.length !== pixels * 4) throw new Error(`Expected ${pixels * 4} values, got ${rgba.length}.`);
	let max = 0;
	for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3 && rgba[i] > max) max = rgba[i];
	const scale = max > 0 ? 1 / max : 1;
	const out = new Float32Array(pixels * 3);
	for (let p = 0; p < pixels; p++) {
		for (let c = 0; c < 3; c++) out[c * pixels + p] = rgba[p * 4 + c] * scale - 0.5;
	}
	return out;
}

/** The model's output → 0–1, stretched so the weakest prediction is 0 and the strongest 1. */
export function normalise(prediction: ArrayLike<number>): Float32Array {
	let min = Infinity;
	let max = -Infinity;
	for (let i = 0; i < prediction.length; i++) {
		if (prediction[i] < min) min = prediction[i];
		if (prediction[i] > max) max = prediction[i];
	}
	const range = max - min || Infinity;
	const out = new Float32Array(prediction.length);
	for (let i = 0; i < prediction.length; i++) out[i] = (prediction[i] - min) / range;
	return out;
}

/** The model's output → alpha values 0–255, stretched as `normalise` does. */
export function toMask(prediction: ArrayLike<number>): Uint8ClampedArray {
	const n = normalise(prediction);
	const mask = new Uint8ClampedArray(n.length);
	for (let i = 0; i < n.length; i++) mask[i] = Math.round(n[i] * 255);
	return mask;
}

/** Mean of each pixel's (2r + 1)² neighbourhood, counting only the pixels inside the image. */
export function boxBlur(src: Float32Array, width: number, height: number, r: number): Float32Array {
	const tmp = new Float32Array(src.length);
	const out = new Float32Array(src.length);
	for (let y = 0; y < height; y++) blurLine(src, tmp, y * width, 1, width, r);
	for (let x = 0; x < width; x++) blurLine(tmp, out, x, width, height, r);
	return out;
}

function blurLine(src: Float32Array, dst: Float32Array, start: number, step: number, n: number, r: number) {
	let sum = 0;
	for (let i = 0; i < Math.min(r, n); i++) sum += src[start + i * step];
	for (let i = 0; i < n; i++) {
		if (i + r < n) sum += src[start + (i + r) * step];
		if (i - r - 1 >= 0) sum -= src[start + (i - r - 1) * step];
		dst[start + i * step] = sum / (Math.min(n - 1, i + r) - Math.max(0, i - r) + 1);
	}
}

/**
 * What the full-resolution pass needs, all at the model's size: the alpha, and the blurred
 * foreground and background colours for taking the background's tint out of the subject's edge.
 */
export interface Refinement {
	size: number;
	alpha: Float32Array;
	/** Planar RGB, 0–1. */
	fg: Float32Array;
	bg: Float32Array;
}

/**
 * `small` is the photo at the model's size (RGBA), `alpha` the model's normalised prediction.
 * The colours come from Forte & Pitié's blur-fusion foreground estimator ("Approximate Fast
 * Foreground Colour Estimation", 2021): two passes, a wide blur then a narrow one.
 */
export function prepareRefinement(
	small: ArrayLike<number>,
	alpha: Float32Array,
	size = MODEL_SIZE,
	radii = [32, 3],
): Refinement {
	const n = size * size;
	const image = new Float32Array(n * 3);
	for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) image[c * n + i] = small[i * 4 + c] / 255;
	// Pass by pass: the foreground estimate, and the blurred foreground and background.
	let F = image;
	let blurredF = image;
	let blurredB = image;
	for (const r of radii) {
		const blurredA = boxBlur(alpha, size, size, r);
		const nextF = new Float32Array(n * 3);
		const nextBlurredF = new Float32Array(n * 3);
		const nextBlurredB = new Float32Array(n * 3);
		for (let c = 0; c < 3; c++) {
			const fa = new Float32Array(n);
			const ba = new Float32Array(n);
			for (let i = 0; i < n; i++) {
				fa[i] = F[c * n + i] * alpha[i];
				ba[i] = blurredB[c * n + i] * (1 - alpha[i]);
			}
			const bfa = boxBlur(fa, size, size, r);
			const bba = boxBlur(ba, size, size, r);
			for (let i = 0; i < n; i++) {
				const al = alpha[i];
				const f = bfa[i] / (blurredA[i] + 1e-5);
				const bg = bba[i] / (1 - blurredA[i] + 1e-5);
				nextBlurredF[c * n + i] = f;
				nextBlurredB[c * n + i] = bg;
				nextF[c * n + i] = clamp01(f + al * (image[c * n + i] - al * f - (1 - al) * bg));
			}
		}
		F = nextF;
		blurredF = nextBlurredF;
		blurredB = nextBlurredB;
	}
	return { size, alpha, fg: blurredF, bg: blurredB };
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * The full-resolution cut-out, written over `rgba` (the photo, width × height): the alpha,
 * enlarged smoothly, and on the edge, where alpha is between 0 and 1, the subject's colour without
 * the background's tint.
 */
export function applyRefinement(rgba: Uint8ClampedArray, width: number, height: number, ref: Refinement) {
	const { size, alpha, fg, bg } = ref;
	const n = size * size;
	const sx = size / width;
	const sy = size / height;
	for (let y = 0; y < height; y++) {
		const fy = Math.min(size - 1, Math.max(0, (y + 0.5) * sy - 0.5));
		const y0 = Math.floor(fy);
		const y1 = Math.min(size - 1, y0 + 1);
		const wy = fy - y0;
		for (let x = 0; x < width; x++) {
			const fx = Math.min(size - 1, Math.max(0, (x + 0.5) * sx - 0.5));
			const x0 = Math.floor(fx);
			const x1 = Math.min(size - 1, x0 + 1);
			const wx = fx - x0;
			const i00 = y0 * size + x0;
			const i01 = y0 * size + x1;
			const i10 = y1 * size + x0;
			const i11 = y1 * size + x1;
			const w00 = (1 - wx) * (1 - wy);
			const w01 = wx * (1 - wy);
			const w10 = (1 - wx) * wy;
			const w11 = wx * wy;
			const lerp = (t: Float32Array, o: number) =>
				t[o + i00] * w00 + t[o + i01] * w01 + t[o + i10] * w10 + t[o + i11] * w11;
			const p = (y * width + x) * 4;
			const al = clamp01(lerp(alpha, 0));
			rgba[p + 3] = Math.round(al * 255);
			if (al <= 0 || al >= 1) continue;
			for (let c = 0; c < 3; c++) {
				const f = lerp(fg, c * n);
				const k = lerp(bg, c * n);
				rgba[p + c] = Math.round(clamp01(f + al * (rgba[p + c] / 255 - al * f - (1 - al) * k)) * 255);
			}
		}
	}
}

/**
 * Sharpen or soften a mask's edge. `amount` from −1 (soft, keeps faint areas) to 1 (hard cut-out);
 * 0 leaves it as it is.
 */
export function adjustMask(mask: Uint8ClampedArray, amount: number): Uint8ClampedArray {
	if (amount === 0) return mask;
	const table = edgeCurve(amount);
	const out = new Uint8ClampedArray(mask.length);
	for (let i = 0; i < mask.length; i++) out[i] = table[mask[i]];
	return out;
}

/** The 256-entry table `adjustMask` applies: a logistic curve around the midpoint. */
export function edgeCurve(amount: number): Uint8ClampedArray {
	const table = new Uint8ClampedArray(256);
	const steepness = amount > 0 ? 1 + amount * 14 : 1 / (1 - amount * 2.5);
	const lift = amount < 0 ? -amount * 0.25 : 0;
	const y0 = 1 / (1 + Math.exp(steepness * 4));
	const y1 = 1 / (1 + Math.exp(-steepness * 4));
	for (let v = 0; v < 256; v++) {
		if (amount === 0) {
			table[v] = v;
			continue;
		}
		const x = v / 255 + lift;
		const y = 1 / (1 + Math.exp(-steepness * 8 * (x - 0.5)));
		table[v] = Math.round(((y - y0) / (y1 - y0)) * 255);
	}
	return table;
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
