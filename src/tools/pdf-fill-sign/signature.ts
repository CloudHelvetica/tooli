/** Pixel helpers for making a signature image. Pure: they work on RGBA arrays (canvas ImageData). */

export interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** The smallest box holding every pixel more opaque than `threshold` (0–255), or undefined if none is. */
export function inkBounds(
	data: Uint8ClampedArray,
	width: number,
	height: number,
	threshold = 16,
): Bounds | undefined {
	let minX = width;
	let minY = height;
	let maxX = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (data[(y * width + x) * 4 + 3]! <= threshold) continue;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
	}
	return maxX < 0 ? undefined : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** Grow `bounds` by `margin` pixels on every side, staying inside a `width` × `height` image. */
export function pad(bounds: Bounds, margin: number, width: number, height: number): Bounds {
	const x = Math.max(0, bounds.x - margin);
	const y = Math.max(0, bounds.y - margin);
	return {
		x,
		y,
		width: Math.min(width, bounds.x + bounds.width + margin) - x,
		height: Math.min(height, bounds.y + bounds.height + margin) - y,
	};
}

/**
 * Make paper transparent, for a photo or scan of a signature: pixels lighter
 * than `light` (by luminance, 0–255) disappear, ones darker than `dark` stay,
 * and those in between fade, which keeps the ink's edges smooth. In place.
 */
export function clearBackground(data: Uint8ClampedArray, light = 210, dark = 150): void {
	for (let i = 0; i < data.length; i += 4) {
		const luminance = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
		const keep = luminance <= dark ? 1 : luminance >= light ? 0 : (light - luminance) / (light - dark);
		data[i + 3] = Math.round(data[i + 3]! * keep);
	}
}
