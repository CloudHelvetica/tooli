/** Find the main colours of an image with k-means. Pure: works on RGBA pixel arrays. */
import { rgbToHsl, toHex, type Rgba } from '../color/logic';

export interface Swatch {
	color: Rgba;
	/** Share of the image's (opaque) pixels, 0–1. */
	share: number;
}

type Vec = [number, number, number];

/** Up to `maxSamples` opaque pixels, evenly spread over the image. */
export function samplePixels(rgba: ArrayLike<number>, maxSamples = 40000): Vec[] {
	const total = rgba.length / 4;
	const step = Math.max(1, Math.floor(total / maxSamples));
	const out: Vec[] = [];
	for (let i = 0; i < total; i += step) {
		const o = i * 4;
		if (rgba[o + 3] < 128) continue;
		out.push([rgba[o], rgba[o + 1], rgba[o + 2]]);
	}
	return out;
}

const dist2 = (a: Vec, b: Vec) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/**
 * The `count` main colours, most common first. Deterministic: centres start at the most common
 * colour and then the colours farthest from those already chosen (k-means++ without randomness).
 */
export function extractPalette(rgba: ArrayLike<number>, count = 6, iterations = 12): Swatch[] {
	const pixels = samplePixels(rgba);
	if (!pixels.length) return [];

	// Bucket to 5 bits per channel so similar shades count together when seeding.
	const buckets = new Map<number, { sum: Vec; n: number }>();
	for (const p of pixels) {
		const key = ((p[0] >> 3) << 10) | ((p[1] >> 3) << 5) | (p[2] >> 3);
		const b = buckets.get(key) ?? { sum: [0, 0, 0], n: 0 };
		b.sum[0] += p[0];
		b.sum[1] += p[1];
		b.sum[2] += p[2];
		b.n++;
		buckets.set(key, b);
	}
	const colours = [...buckets.values()]
		.map((b) => ({ c: [b.sum[0] / b.n, b.sum[1] / b.n, b.sum[2] / b.n] as Vec, n: b.n }))
		.sort((a, b) => b.n - a.n);
	const k = Math.min(count, colours.length);
	const centres: Vec[] = [colours[0].c];
	while (centres.length < k) {
		// Weight distance by population so a few stray pixels don't win.
		let best = colours[0];
		let bestScore = -1;
		for (const colour of colours) {
			const d = Math.min(...centres.map((c) => dist2(c, colour.c)));
			const score = d * Math.sqrt(colour.n);
			if (score > bestScore) {
				bestScore = score;
				best = colour;
			}
		}
		if (bestScore <= 0) break;
		centres.push(best.c);
	}

	const counts = new Array<number>(centres.length).fill(0);
	for (let it = 0; it < iterations; it++) {
		const sums = centres.map(() => [0, 0, 0] as Vec);
		counts.fill(0);
		for (const colour of colours) {
			let nearest = 0;
			let nearestD = Infinity;
			for (let c = 0; c < centres.length; c++) {
				const d = dist2(centres[c], colour.c);
				if (d < nearestD) {
					nearestD = d;
					nearest = c;
				}
			}
			const s = sums[nearest];
			s[0] += colour.c[0] * colour.n;
			s[1] += colour.c[1] * colour.n;
			s[2] += colour.c[2] * colour.n;
			counts[nearest] += colour.n;
		}
		let moved = false;
		for (let c = 0; c < centres.length; c++) {
			if (!counts[c]) continue;
			const next: Vec = [sums[c][0] / counts[c], sums[c][1] / counts[c], sums[c][2] / counts[c]];
			if (dist2(next, centres[c]) > 0.25) moved = true;
			centres[c] = next;
		}
		if (!moved) break;
	}

	const total = pixels.length;
	return centres
		.map((c, i) => ({
			color: { r: Math.round(c[0]), g: Math.round(c[1]), b: Math.round(c[2]), a: 1 },
			share: counts[i] / total,
		}))
		.filter((s) => s.share > 0)
		.sort((a, b) => b.share - a.share);
}

/** A rough colour name for a swatch ("Dark blue", "Light grey"), for labels and CSS names. */
export function colourName(color: Rgba): string {
	const { h, s, l } = rgbToHsl(color);
	const tone = l < 30 ? 'Dark ' : l > 75 ? 'Light ' : '';
	if (l < 8) return 'Black';
	if (l > 95) return 'White';
	if (s < 18) return `${tone}grey`.replace(/^./, (c) => c.toUpperCase());
	const hues: [number, string][] = [
		[15, 'red'],
		[40, 'orange'],
		[65, 'yellow'],
		[160, 'green'],
		[195, 'teal'],
		[255, 'blue'],
		[290, 'purple'],
		[335, 'pink'],
		[360, 'red'],
	];
	const name = hues.find(([max]) => h < max)?.[1] ?? 'red';
	if (name === 'orange' && l < 45) return 'Brown';
	return `${tone}${name}`.replace(/^./, (c) => c.toUpperCase());
}

export type ExportFormat = 'hex' | 'css' | 'scss' | 'tailwind' | 'json';

/** The palette as text to paste into code. */
export function exportPalette(swatches: Swatch[], format: ExportFormat): string {
	const hexes = swatches.map((s) => toHex(s.color, false));
	const names = uniqueSlugs(swatches.map((s) => colourName(s.color)));
	switch (format) {
		case 'hex':
			return hexes.join('\n');
		case 'css':
			return `:root {\n${hexes.map((h, i) => `\t--color-${names[i]}: ${h};`).join('\n')}\n}`;
		case 'scss':
			return hexes.map((h, i) => `$color-${names[i]}: ${h};`).join('\n');
		case 'tailwind':
			return `@theme {\n${hexes.map((h, i) => `\t--color-${names[i]}: ${h};`).join('\n')}\n}`;
		case 'json':
			return JSON.stringify(
				swatches.map((s, i) => ({ name: names[i], hex: hexes[i], share: Math.round(s.share * 1000) / 1000 })),
				null,
				2,
			);
	}
}

function uniqueSlugs(names: string[]): string[] {
	const seen = new Map<string, number>();
	return names.map((name) => {
		const slug = name.toLowerCase().replace(/\s+/g, '-');
		const n = (seen.get(slug) ?? 0) + 1;
		seen.set(slug, n);
		return n === 1 ? slug : `${slug}-${n}`;
	});
}
