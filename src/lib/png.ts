/**
 * A small PNG encoder for pixels decoded in JavaScript (no canvas, so it
 * works in workers and Node tests too). Compression uses the platform's
 * Deflate (CompressionStream). Lossless: picks the smallest exact form —
 * 1-bit for black-and-white images, a palette for images with few colours,
 * otherwise 8-bit grey, grey + alpha, RGB or RGBA with adaptive row filters.
 */
import { concatBytes, crc32 } from './zip';

export interface RawImage {
	width: number;
	height: number;
	/** Samples per pixel: 1 grey, 2 grey + alpha, 3 RGB, 4 RGBA. */
	channels: 1 | 2 | 3 | 4;
	/** 8-bit samples, row by row with no padding: width × height × channels bytes. */
	data: Uint8Array;
}

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR_TYPE = { 1: 0, 2: 4, 3: 2, 4: 6 } as const;
/** Largest image this encoder accepts (PNG's limit is 2³¹ − 1 per side; memory is the real limit). */
const MAX_PIXELS = 400_000_000;

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

/** zlib-wrapped Deflate, as PNG's IDAT needs. */
export async function deflate(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new CompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The colours of an RGB(A) image if there are at most 256 of them (packed as 0xRRGGBBAA). */
function paletteOf(image: RawImage): Map<number, number> | undefined {
	const { channels, data } = image;
	if (channels < 3) return undefined;
	const colors = new Map<number, number>();
	for (let i = 0; i < data.length; i += channels) {
		const key =
			((data[i]! << 24) |
				(data[i + 1]! << 16) |
				(data[i + 2]! << 8) |
				(channels === 4 ? data[i + 3]! : 255)) >>>
			0;
		if (!colors.has(key)) {
			if (colors.size === 256) return undefined;
			colors.set(key, colors.size);
		}
	}
	return colors;
}

const isBilevel = (image: RawImage) => image.channels === 1 && image.data.every((v) => v === 0 || v === 255);

/** Rows packed at `bits` per index, each row starting with filter type 0 (none). */
function packRows(
	width: number,
	height: number,
	bits: 1 | 2 | 4 | 8,
	value: (p: number) => number,
): Uint8Array {
	const stride = Math.ceil((width * bits) / 8);
	const out = new Uint8Array(height * (stride + 1));
	const perByte = 8 / bits;
	for (let y = 0; y < height; y++) {
		const row = y * (stride + 1) + 1;
		for (let x = 0; x < width; x++) {
			const v = value(y * width + x);
			if (bits === 8) out[row + x] = v;
			else out[row + Math.floor(x / perByte)]! |= v << (8 - bits * ((x % perByte) + 1));
		}
	}
	return out;
}

/**
 * Filter every row with whichever of the five PNG filters gives the smallest
 * sum of absolute values (the heuristic libpng recommends).
 */
function filterRows(data: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
	const stride = width * bpp;
	const out = new Uint8Array(height * (stride + 1));
	const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride));
	const zero = new Uint8Array(stride);
	for (let y = 0; y < height; y++) {
		const row = data.subarray(y * stride, (y + 1) * stride);
		const above = y ? data.subarray((y - 1) * stride, y * stride) : zero;
		let best = 0;
		let bestScore = Infinity;
		for (let type = 0; type < 5; type++) {
			const target = candidates[type]!;
			let score = 0;
			for (let i = 0; i < stride; i++) {
				const left = i >= bpp ? row[i - bpp]! : 0;
				const up = above[i]!;
				let guess = 0;
				if (type === 1) guess = left;
				else if (type === 2) guess = up;
				else if (type === 3) guess = (left + up) >> 1;
				else if (type === 4) {
					const upLeft = i >= bpp ? above[i - bpp]! : 0;
					const p = left + up - upLeft;
					const pa = Math.abs(p - left);
					const pb = Math.abs(p - up);
					const pc = Math.abs(p - upLeft);
					guess = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
				}
				const value = (row[i]! - guess) & 255;
				target[i] = value;
				score += value < 128 ? value : 256 - value;
				if (score >= bestScore) break;
			}
			if (score < bestScore) {
				bestScore = score;
				best = type;
			}
		}
		// Candidates that lost stopped early, but the winner was always written in full.
		const at = y * (stride + 1);
		out[at] = best;
		out.set(candidates[best]!, at + 1);
	}
	return out;
}

/** Encode 8-bit pixels as a PNG file. */
/** An RGB(A) image whose pixels are all grey, as grey (and alpha) channels; undefined otherwise. */
function asGrey(image: RawImage): RawImage | undefined {
	const { width, height, channels, data } = image;
	if (channels < 3) return undefined;
	const n = width * height;
	for (let p = 0, i = 0; p < n; p++, i += channels)
		if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) return undefined;
	const out = new Uint8Array(n * (channels - 2));
	for (let p = 0, i = 0, o = 0; p < n; p++, i += channels) {
		out[o++] = data[i]!;
		if (channels === 4) out[o++] = data[i + 3]!;
	}
	return { width, height, channels: channels === 4 ? 2 : 1, data: out };
}

export async function encodePng(image: RawImage): Promise<Uint8Array> {
	const { width, height, channels, data } = image;
	if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0))
		throw new Error('The image has no pixels.');
	if (width * height > MAX_PIXELS) throw new Error('The image is too large to save as PNG here.');
	if (data.length < width * height * channels) throw new Error('The image data is incomplete.');
	// Grey pictures stored as RGB are written as greyscale: smaller, and what they are.
	const grey = asGrey(image);
	if (grey) return encodePng(grey);

	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	const chunks: Uint8Array[] = [];
	let raw: Uint8Array;

	const palette = paletteOf(image);
	if (isBilevel(image)) {
		header[8] = 1;
		header[9] = 0;
		raw = packRows(width, height, 1, (p) => data[p]! >> 7);
	} else if (palette) {
		const bits = palette.size <= 2 ? 1 : palette.size <= 4 ? 2 : palette.size <= 16 ? 4 : 8;
		header[8] = bits;
		header[9] = 3;
		const plte = new Uint8Array(palette.size * 3);
		const alpha = new Uint8Array(palette.size);
		for (const [color, index] of palette) {
			plte.set([color >>> 24, (color >>> 16) & 255, (color >>> 8) & 255], index * 3);
			alpha[index] = color & 255;
		}
		chunks.push(chunk('PLTE', plte));
		// Only as many alpha entries as needed: trailing opaque entries can be left out.
		let last = alpha.length;
		while (last > 0 && alpha[last - 1] === 255) last--;
		if (last) chunks.push(chunk('tRNS', alpha.subarray(0, last)));
		raw = packRows(width, height, bits, (p) => {
			const i = p * channels;
			const key =
				((data[i]! << 24) |
					(data[i + 1]! << 16) |
					(data[i + 2]! << 8) |
					(channels === 4 ? data[i + 3]! : 255)) >>>
				0;
			return palette.get(key)!;
		});
	} else {
		header[8] = 8;
		header[9] = COLOR_TYPE[channels];
		raw = filterRows(data.subarray(0, width * height * channels), width, height, channels);
	}
	return concatBytes([
		SIGNATURE,
		chunk('IHDR', header),
		...chunks,
		chunk('IDAT', await deflate(raw)),
		chunk('IEND', new Uint8Array()),
	]);
}
