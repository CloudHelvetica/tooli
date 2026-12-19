/** Tracing settings and clean-up for imagetracerjs output. Pure. */
import ImageTracer from 'imagetracerjs';

export type Style = 'logo' | 'illustration' | 'detailed' | 'bw';

export interface TraceOptions {
	style: Style;
	/** Colours for 'logo' and 'illustration'. */
	colors: number;
	/** 0–100: how much small detail to drop and how smooth curves get. */
	smoothing: number;
	/** For 'bw': lightness (0–255) below which a pixel is black. */
	threshold: number;
	/** Leave out fully transparent and, for 'bw', white areas. */
	removeBackground: boolean;
}

export const STYLES: Record<Style, string> = {
	logo: 'Logo or icon (few colours)',
	illustration: 'Illustration',
	detailed: 'Detailed (photo-like)',
	bw: 'Black and white',
};

export interface Pixels {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}

/** Turn pixels black or white at `threshold`; transparent pixels stay transparent. */
export function threshold(image: Pixels, level: number): Pixels {
	const data = new Uint8ClampedArray(image.data);
	for (let i = 0; i < data.length; i += 4) {
		const l = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
		const v = l < level ? 0 : 255;
		data[i] = data[i + 1] = data[i + 2] = v;
		data[i + 3] = data[i + 3]! < 128 ? 0 : 255;
	}
	return { width: image.width, height: image.height, data };
}

function tracerOptions(o: TraceOptions): Record<string, unknown> {
	const s = Math.max(0, Math.min(100, o.smoothing)) / 100;
	const base = {
		ltres: 0.5 + s * 2,
		qtres: 0.5 + s * 2,
		pathomit: Math.round(2 + s * 30),
		rightangleenhance: true,
		colorsampling: 2,
		mincolorratio: 0,
		colorquantcycles: 3,
		layering: 0,
		strokewidth: 0,
		linefilter: s > 0.5,
		scale: 1,
		roundcoords: 1,
		viewbox: true,
		desc: false,
		lcpr: 0,
		qcpr: 0,
		blurradius: s > 0.6 ? 2 : 0,
		blurdelta: 20,
	};
	switch (o.style) {
		case 'bw':
			return {
				...base,
				colorsampling: 0,
				colorquantcycles: 1,
				numberofcolors: 2,
				pal: [
					{ r: 0, g: 0, b: 0, a: 255 },
					{ r: 255, g: 255, b: 255, a: 255 },
					{ r: 0, g: 0, b: 0, a: 0 },
				],
			};
		case 'logo':
			return { ...base, numberofcolors: Math.max(2, Math.min(16, o.colors)), colorquantcycles: 5 };
		case 'illustration':
			return { ...base, numberofcolors: Math.max(2, Math.min(64, o.colors)) };
		case 'detailed':
			return {
				...base,
				numberofcolors: 64,
				pathomit: Math.round(s * 8),
				ltres: 0.5,
				qtres: 0.5,
				roundcoords: 2,
			};
	}
}

/** Remove invisible paths (and white ones when asked), and tidy the root element. */
export function cleanSvg(svg: string, removeWhite: boolean): string {
	let out = svg
		.replace(/<path\b[^>]*\bopacity="0"[^>]*\/>/g, '')
		.replace(/<path\b[^>]*\bfill-opacity="0"[^>]*\/>/g, '');
	if (removeWhite) out = out.replace(/<path\b[^>]*\bfill="rgb\(255,255,255\)"[^>]*\/>/g, '');
	// imagetracer writes stroke="…" stroke-width="0" on every path: drop the no-op strokes.
	out = out.replace(/ stroke="[^"]*" stroke-width="0"/g, '').replace(/ opacity="1"/g, '');
	out = out.replace(/<svg ([^>]*)desc="[^"]*"/, '<svg $1');
	return out;
}

export function trace(image: Pixels, o: TraceOptions): string {
	const input = o.style === 'bw' ? threshold(image, o.threshold) : image;
	const svg = ImageTracer.imagedataToSVG(
		{ width: input.width, height: input.height, data: input.data },
		tracerOptions(o),
	);
	return cleanSvg(svg, o.removeBackground && o.style === 'bw');
}

export const countPaths = (svg: string) => svg.match(/<path\b/g)?.length ?? 0;
