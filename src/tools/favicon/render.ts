/**
 * Browser-only drawing for the favicon generator: loading the picture, drawing each icon on a
 * canvas and encoding it as PNG. Sizes and positions come from logic.ts.
 */
import {
	halvingSteps,
	imageSvg,
	placeImage,
	placeText,
	svgBox,
	type Fit,
	type Layout,
	type TextMetrics100,
} from './logic';

/** A picture chosen by the user: decoded pixels, or SVG text drawn as a vector at each size. */
export type Picture =
	| { kind: 'bitmap'; name: string; width: number; height: number; image: ImageBitmap }
	| { kind: 'svg'; name: string; width: number; height: number; svg: string; removed: number };

/** Draws an icon's picture or letters; the canvas is already clipped to the icon's shape. */
export type Painter = (ctx: CanvasRenderingContext2D, layout: Layout) => void | Promise<void>;

const isSvgFile = (file: File) => file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name);

/** Load an SVG as an image, as `<img>` does: scripts in it don't run and it loads nothing. */
async function loadSvgImage(svg: string): Promise<HTMLImageElement> {
	const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
	const img = new Image();
	img.decoding = 'async';
	img.src = url;
	try {
		await img.decode();
		return img;
	} catch {
		throw new Error("This SVG couldn't be drawn. Check that it's a complete, valid SVG file.");
	} finally {
		URL.revokeObjectURL(url);
	}
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Parse an SVG and take out what an icon can't use: scripts and event handlers, which would run
 * if favicon.svg were opened on its own, and embedded HTML (foreignObject), which stops the
 * browser from saving the drawing as PNG. Returns the SVG and how many things were removed.
 */
export function cleanSvg(text: string): { svg: string; removed: number } {
	const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
	const error = doc.querySelector('parsererror');
	if (error) {
		const at = /line (\d+) at column (\d+)/i.exec(error.textContent ?? '');
		throw new Error(`This SVG isn't valid XML${at ? ` (line ${at[1]}, column ${at[2]})` : ''}.`);
	}
	const root = doc.documentElement;
	if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS)
		throw new Error("This file isn't an SVG image.");
	let removed = 0;
	for (const el of doc.querySelectorAll('script, foreignObject')) {
		el.remove();
		removed++;
	}
	for (const el of [root, ...root.querySelectorAll('*')])
		for (const attr of [...el.attributes]) {
			const handler = /^on/i.test(attr.name);
			const scriptLink = /(^|:)href$/i.test(attr.name) && /^\s*javascript:/i.test(attr.value);
			if (handler || scriptLink) {
				el.removeAttributeNode(attr);
				removed++;
			}
		}
	return { svg: new XMLSerializer().serializeToString(root), removed };
}

export async function loadPicture(file: File): Promise<Picture> {
	if (isSvgFile(file)) {
		const { svg, removed } = cleanSvg(await file.text());
		const { width, height } = svgBox(svg);
		await loadSvgImage(svg);
		return { kind: 'svg', name: file.name, width, height, svg, removed };
	}
	try {
		const image = await createImageBitmap(file);
		return { kind: 'bitmap', name: file.name, width: image.width, height: image.height, image };
	} catch {
		throw new Error(
			`“${file.name}” isn't an image this browser can open. Try a PNG, JPEG, WebP, GIF or SVG file.`,
		);
	}
}

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(width));
	canvas.height = Math.max(1, Math.round(height));
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error("This browser couldn't create a drawing surface.");
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';
	return [canvas, ctx];
}

/** The icon's outline as the current path. */
function shapePath(ctx: CanvasRenderingContext2D, layout: Layout): void {
	const { size, radius } = layout;
	ctx.beginPath();
	if (radius >= size / 2) ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
	else if (radius > 0) ctx.roundRect(0, 0, size, size, radius);
	else ctx.rect(0, 0, size, size);
}

/** Draw one icon: the background shape, then the picture or letters clipped to it. */
export async function drawIcon(layout: Layout, paint: Painter): Promise<HTMLCanvasElement> {
	const [canvas, ctx] = canvasOf(layout.size, layout.size);
	shapePath(ctx, layout);
	if (layout.background) {
		ctx.fillStyle = layout.background;
		ctx.fill();
	}
	ctx.save();
	ctx.clip();
	await paint(ctx, layout);
	ctx.restore();
	return canvas;
}

/** A bitmap, shrunk by halving to the size it's drawn at so small icons stay crisp, not jagged. */
export function bitmapPainter(image: ImageBitmap, fit: Fit): Painter {
	return (ctx, layout) => {
		const p = placeImage(image.width, image.height, layout.content, fit);
		let source: CanvasImageSource = image;
		let [sx, sy, sw, sh] = [p.sx, p.sy, p.sw, p.sh];
		for (const step of halvingSteps(p.sw, p.sh, p.dw, p.dh).slice(0, -1)) {
			const [canvas, stepCtx] = canvasOf(step.width, step.height);
			stepCtx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
			[source, sx, sy, sw, sh] = [canvas, 0, 0, canvas.width, canvas.height];
		}
		ctx.drawImage(source, sx, sy, sw, sh, p.dx, p.dy, p.dw, p.dh);
	};
}

/**
 * An SVG picture: the whole icon is built as an SVG (the same one favicon.svg holds) and drawn
 * as a vector at the icon's size, so every size is sharp.
 */
export async function drawSvgIcon(layout: Layout, svg: string, fit: Fit): Promise<HTMLCanvasElement> {
	const document = imageSvg(layout, svg, fit).replace(
		'<svg ',
		`<svg width="${layout.size}" height="${layout.size}" `,
	);
	const image = await loadSvgImage(document);
	const [canvas, ctx] = canvasOf(layout.size, layout.size);
	ctx.drawImage(image, 0, 0, layout.size, layout.size);
	return canvas;
}

export interface TextFont {
	stack: string;
	weight: number;
	color: string;
}

const cssFont = (font: TextFont, size: number) => `${font.weight} ${size}px ${font.stack}`;

/** Measure the inked outline of letters at a font size of 100. */
export function measureText(text: string, font: TextFont): TextMetrics100 {
	const [, ctx] = canvasOf(1, 1);
	ctx.font = cssFont(font, 100);
	const m = ctx.measureText(text);
	return {
		left: m.actualBoundingBoxLeft,
		right: m.actualBoundingBoxRight,
		ascent: m.actualBoundingBoxAscent,
		descent: m.actualBoundingBoxDescent,
	};
}

export function textPainter(text: string, font: TextFont, metrics: TextMetrics100): Painter {
	return (ctx, layout) => {
		const { fontSize, x, y } = placeText(metrics, layout.content);
		ctx.font = cssFont(font, fontSize);
		ctx.textAlign = 'left';
		ctx.textBaseline = 'alphabetic';
		ctx.fillStyle = font.color;
		ctx.fillText(text, x, y);
	};
}

export function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => {
		try {
			canvas.toBlob(
				(blob) => (blob ? resolve(blob) : reject(new Error("This browser couldn't save the icon as PNG."))),
				'image/png',
			);
		} catch {
			// A drawing the browser considers "tainted" can't be read back.
			reject(new Error("This browser won't save this picture as PNG. Try another file or format."));
		}
	});
}
