/**
 * Pure logic for the favicon generator: which files to make, where the background and the
 * picture or letters go in each, the ICO container, favicon.svg, site.webmanifest and the HTML
 * snippet. Drawing and PNG encoding happen on a canvas in render.ts.
 */

// ----- Options -----

export type Shape = 'square' | 'rounded' | 'circle';
export type Fit = 'contain' | 'cover';

export interface IconStyle {
	shape: Shape;
	/** Corner radius of the rounded shape, as a share of the icon's size (0–0.5). */
	radius: number;
	/** Background colour (#rrggbb), or null for a transparent background. */
	background: string | null;
	/** Space around the picture or letters, as a share of the icon's size (0–0.4). */
	padding: number;
}

/** What each file is for decides how it is laid out. */
export type Role = 'favicon' | 'apple' | 'android' | 'maskable';

export interface Output {
	name: string;
	size: number;
	role: Role;
	label: string;
}

/** The PNG files, in the order they are listed. favicon.ico holds the ICO_SIZES. */
export const PNG_OUTPUTS: Output[] = [
	{ name: 'favicon-16x16.png', size: 16, role: 'favicon', label: 'Browser tab' },
	{ name: 'favicon-32x32.png', size: 32, role: 'favicon', label: 'Browser tab, high resolution' },
	{ name: 'apple-touch-icon.png', size: 180, role: 'apple', label: 'iPhone and iPad home screen' },
	{ name: 'android-chrome-192x192.png', size: 192, role: 'android', label: 'Android home screen' },
	{ name: 'android-chrome-512x512.png', size: 512, role: 'android', label: 'Installed app, splash screen' },
	{ name: 'maskable-icon-512x512.png', size: 512, role: 'maskable', label: 'Android adaptive icon' },
];

export const ICO_SIZES = [16, 32, 48] as const;

/** Opaque icons (Apple's and maskable ones) use white when the background is transparent. */
export const FALLBACK_BACKGROUND = '#ffffff';

/**
 * A maskable icon may be cropped to any shape that contains the centre circle with a radius of
 * 40% of its size. The picture goes in the largest square inside that circle, so no mask cuts it.
 */
export const SAFE_ZONE_RADIUS = 0.4;

// ----- Layout -----

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Layout {
	size: number;
	/** The background colour, or null when transparent. */
	background: string | null;
	/** Corner radius of the icon's outline in pixels: 0 square, size / 2 a circle. */
	radius: number;
	/** Where the picture or letters go. */
	content: Box;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Corner radius in pixels for a shape at a size. */
export function cornerRadius(style: IconStyle, size: number): number {
	if (style.shape === 'circle') return size / 2;
	if (style.shape === 'rounded') return clamp(style.radius, 0, 0.5) * size;
	return 0;
}

/**
 * The layout of one file. Favicons and Android icons use the chosen shape and background;
 * Apple's icon is an opaque square (iOS rounds the corners itself and turns transparency black);
 * the maskable icon is an opaque square with the picture inside the safe zone.
 */
export function iconLayout(size: number, role: Role, style: IconStyle): Layout {
	if (role === 'maskable') {
		const side = SAFE_ZONE_RADIUS * Math.SQRT2 * size;
		const at = (size - side) / 2;
		return {
			size,
			background: style.background ?? FALLBACK_BACKGROUND,
			radius: 0,
			content: { x: at, y: at, width: side, height: side },
		};
	}
	const inset = clamp(style.padding, 0, 0.4) * size;
	const content = { x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset };
	if (role === 'apple')
		return { size, background: style.background ?? FALLBACK_BACKGROUND, radius: 0, content };
	return { size, background: style.background, radius: cornerRadius(style, size), content };
}

export interface Placement {
	/** The part of the source image to draw… */
	sx: number;
	sy: number;
	sw: number;
	sh: number;
	/** …and where it goes. */
	dx: number;
	dy: number;
	dw: number;
	dh: number;
}

/** Fit a picture into a box: whole and centred ("contain"), or filling it, cropped at the centre ("cover"). */
export function placeImage(width: number, height: number, box: Box, fit: Fit): Placement {
	if (!(width > 0 && height > 0)) throw new Error('This image has no size.');
	if (fit === 'cover') {
		const scale = Math.max(box.width / width, box.height / height);
		const sw = box.width / scale;
		const sh = box.height / scale;
		return {
			sx: (width - sw) / 2,
			sy: (height - sh) / 2,
			sw,
			sh,
			dx: box.x,
			dy: box.y,
			dw: box.width,
			dh: box.height,
		};
	}
	const scale = Math.min(box.width / width, box.height / height);
	const dw = width * scale;
	const dh = height * scale;
	return {
		sx: 0,
		sy: 0,
		sw: width,
		sh: height,
		dx: box.x + (box.width - dw) / 2,
		dy: box.y + (box.height - dh) / 2,
		dw,
		dh,
	};
}

/**
 * Sizes to shrink a picture through, halving each time, so a large photo becomes a 16 px icon
 * without the aliasing a single big step gives. The last step is the target size.
 */
export function halvingSteps(width: number, height: number, toWidth: number, toHeight: number) {
	const steps: { width: number; height: number }[] = [];
	let w = width;
	let h = height;
	while (w / 2 > toWidth && h / 2 > toHeight) {
		w = Math.round(w / 2);
		h = Math.round(h / 2);
		steps.push({ width: w, height: h });
	}
	steps.push({ width: toWidth, height: toHeight });
	return steps;
}

/** Text measurements at a font size of 100, as canvas `measureText` reports them. */
export interface TextMetrics100 {
	left: number;
	right: number;
	ascent: number;
	descent: number;
}

export interface TextPlacement {
	fontSize: number;
	/** Baseline origin for left-aligned, alphabetic-baseline text. */
	x: number;
	y: number;
}

/** Size and position letters so their inked outline fills the box and sits in its centre. */
export function placeText(metrics: TextMetrics100, box: Box): TextPlacement {
	const inkWidth = metrics.left + metrics.right;
	const inkHeight = metrics.ascent + metrics.descent;
	if (!(inkWidth > 0 && inkHeight > 0)) throw new Error('These characters have nothing to draw.');
	const scale = Math.min(box.width / inkWidth, box.height / inkHeight);
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;
	return {
		fontSize: 100 * scale,
		x: cx - (scale * (metrics.right - metrics.left)) / 2,
		y: cy + (scale * (metrics.ascent - metrics.descent)) / 2,
	};
}

// ----- Text and colours -----

export const FONTS = {
	sans: {
		label: 'Sans serif',
		stack: 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
	},
	serif: { label: 'Serif', stack: 'Georgia, Cambria, "Times New Roman", Times, serif' },
	mono: {
		label: 'Monospace',
		stack: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
	},
	rounded: {
		label: 'Rounded',
		stack: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", "Nunito", system-ui, sans-serif',
	},
} as const;

export type FontId = keyof typeof FONTS;

/** Colour emoji fonts, so emoji draw in colour whatever font is chosen. */
const EMOJI_FONTS = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';

export const fontStack = (font: FontId): string => `${(FONTS[font] ?? FONTS.sans).stack}, ${EMOJI_FONTS}`;

export const WEIGHTS = [400, 500, 600, 700, 800, 900] as const;

/** At most this many characters (letters or emoji) fit legibly in a 16 px icon. */
export const MAX_CHARACTERS = 3;

/** The letters to draw: trimmed, at most MAX_CHARACTERS user-perceived characters. */
export function iconText(input: string): string {
	const text = input.trim();
	if (!text) throw new Error('Type a letter or an emoji for the icon.');
	const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
	if (segments.length > MAX_CHARACTERS)
		throw new Error(`Use up to ${MAX_CHARACTERS} letters or emoji: more can't be read at 16 pixels.`);
	return text;
}

/** "#ABC" or "abcdef" → "#aabbcc"; throws for anything else. */
export function normalizeColor(input: string, label = 'Colour'): string {
	const hex = input.trim().replace(/^#/, '').toLowerCase();
	if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((c) => c + c).join('')}`;
	if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
	throw new Error(`${label} must be a hex colour such as #5b5bd6.`);
}

/** Where the files will live on the site, ending in "/": "" → "/", "icons" → "/icons/". */
export function basePath(input: string): string {
	let path = input.trim();
	if (/[\s"'<>\\]/.test(path)) throw new Error('The folder can’t contain spaces, quotes, < or >.');
	if (!path) return '/';
	if (!/^(https?:\/\/|\/|\.)/i.test(path)) path = `/${path}`;
	return path.endsWith('/') ? path : `${path}/`;
}

/** A warning for pictures too small for the larger icons. */
export function sourceWarning(width: number, height: number, isSvg: boolean): string {
	if (isSvg || Math.min(width, height) >= 512) return '';
	return `This picture is ${width} × ${height} px, so the larger icons (up to 512 px) will look soft. An image of at least 512 × 512 px, or an SVG, gives sharper results.`;
}

// ----- ICO -----

/** Width and height of a PNG, from its IHDR chunk. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
	const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (png.length < 24 || signature.some((byte, i) => png[i] !== byte)) throw new Error('Not a PNG image.');
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	if (view.getUint32(12) !== 0x49484452) throw new Error('This PNG has no header chunk.');
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Wrap PNG images in an ICO container (Windows Vista and every current browser read PNG inside
 * ICO): a 6-byte header, a 16-byte directory entry per image, then the PNGs as they are.
 */
export function buildIco(pngs: Uint8Array[]): Uint8Array {
	if (!pngs.length || pngs.length > 255) throw new Error('An icon file holds 1 to 255 images.');
	const sizes = pngs.map(pngSize);
	for (const { width, height } of sizes)
		if (width < 1 || height < 1 || width > 256 || height > 256)
			throw new Error('Icon images must be between 1 and 256 pixels wide and high.');
	const headerSize = 6 + 16 * pngs.length;
	const out = new Uint8Array(headerSize + pngs.reduce((sum, png) => sum + png.length, 0));
	const view = new DataView(out.buffer);
	view.setUint16(0, 0, true); // reserved
	view.setUint16(2, 1, true); // type: icon
	view.setUint16(4, pngs.length, true);
	let offset = headerSize;
	pngs.forEach((png, i) => {
		const entry = 6 + 16 * i;
		const { width, height } = sizes[i]!;
		out[entry] = width === 256 ? 0 : width; // 0 means 256
		out[entry + 1] = height === 256 ? 0 : height;
		out[entry + 2] = 0; // no palette
		out[entry + 3] = 0; // reserved
		view.setUint16(entry + 4, 1, true); // colour planes
		view.setUint16(entry + 6, 32, true); // bits per pixel
		view.setUint32(entry + 8, png.length, true);
		view.setUint32(entry + 12, offset, true);
		out.set(png, offset);
		offset += png.length;
	});
	return out;
}

// ----- favicon.svg -----

const round = (n: number) => String(Math.round(n * 100) / 100);

export const escapeXml = (text: string): string =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The icon's outline: a rect (square or rounded) or a circle. */
function outline(layout: Layout, attributes: string): string {
	const { size, radius } = layout;
	if (radius >= size / 2)
		return `<circle cx="${round(size / 2)}" cy="${round(size / 2)}" r="${round(size / 2)}"${attributes}/>`;
	return `<rect width="${size}" height="${size}"${radius ? ` rx="${round(radius)}"` : ''}${attributes}/>`;
}

function svgDocument(layout: Layout, body: string, clip: boolean): string {
	const { size } = layout;
	const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">`];
	if (clip && layout.radius) parts.push(`<clipPath id="favicon-shape">${outline(layout, '')}</clipPath>`);
	if (layout.background) parts.push(outline(layout, ` fill="${layout.background}"`));
	parts.push(clip && layout.radius ? `<g clip-path="url(#favicon-shape)">${body}</g>` : body);
	parts.push('</svg>');
	return `${parts.join('')}\n`;
}

/** favicon.svg for letters or emoji, placed as measured on the canvas. */
export function textSvg(
	layout: Layout,
	text: string,
	placement: TextPlacement,
	font: { stack: string; weight: number; color: string },
): string {
	const family = escapeXml(font.stack);
	const body = `<text x="${round(placement.x)}" y="${round(placement.y)}" font-family="${family}" font-size="${round(placement.fontSize)}" font-weight="${font.weight}" fill="${font.color}">${escapeXml(text)}</text>`;
	return svgDocument(layout, body, true);
}

interface Attribute {
	name: string;
	value: string;
}

/** The root `<svg>` start tag of a document and its attributes. */
function rootSvg(svg: string): { start: number; end: number; attributes: Attribute[]; selfClosing: boolean } {
	// Skip the XML declaration, comments and a doctype before the root element.
	const prolog = /^(?:﻿|\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>)*/i.exec(svg)!;
	const start = prolog[0].length;
	const tag = /^<svg(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/.exec(svg.slice(start));
	if (!tag) throw new Error("This file doesn't start with an <svg> element.");
	const attributes = [...tag[1]!.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => ({
		name: m[1]!,
		value: m[2] ?? m[3] ?? '',
	}));
	return { start, end: start + tag[0].length, attributes, selfClosing: tag[2] === '/' };
}

/** The size an SVG declares: its viewBox, or its width and height in pixels. */
export function svgBox(svg: string): { minX: number; minY: number; width: number; height: number } {
	const { attributes } = rootSvg(svg);
	const get = (name: string) => attributes.find((a) => a.name === name)?.value;
	const box = get('viewBox')
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (box?.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0)
		return { minX: box[0]!, minY: box[1]!, width: box[2]!, height: box[3]! };
	const length = (value?: string) =>
		value && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? parseFloat(value) : NaN;
	const width = length(get('width'));
	const height = length(get('height'));
	if (width > 0 && height > 0) return { minX: 0, minY: 0, width, height };
	throw new Error('This SVG has no size: it needs a viewBox, or a width and height in pixels.');
}

/**
 * Re-root an SVG document as a nested `<svg>` placed at `box`: its own viewBox is kept (or made
 * from its width and height) and `preserveAspectRatio` gives "contain" or "cover".
 */
export function nestSvg(svg: string, box: Box, fit: Fit): string {
	const root = rootSvg(svg);
	const { minX, minY, width, height } = svgBox(svg);
	const dropped = new Set(['x', 'y', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'style']);
	const kept = root.attributes.filter((a) => !dropped.has(a.name));
	// Inline styles that size the root (width, height) would fight the box: keep the rest.
	const style = root.attributes
		.find((a) => a.name === 'style')
		?.value.split(';')
		.filter((rule) => rule.trim() && !/^\s*(width|height)\s*:/i.test(rule))
		.join(';');
	const quote = (value: string) => value.replace(/"/g, '&quot;');
	const attributes = [
		`x="${round(box.x)}"`,
		`y="${round(box.y)}"`,
		`width="${round(box.width)}"`,
		`height="${round(box.height)}"`,
		`viewBox="${minX} ${minY} ${width} ${height}"`,
		`preserveAspectRatio="xMidYMid ${fit === 'cover' ? 'slice' : 'meet'}"`,
		...kept.map((a) => `${a.name}="${quote(a.value)}"`),
		...(style ? [`style="${quote(style)}"`] : []),
	];
	const open = `<svg ${attributes.join(' ')}`;
	if (root.selfClosing) return `${open}/>`;
	const close = svg.lastIndexOf('</svg');
	if (close < root.end) throw new Error('This SVG has no closing </svg> tag.');
	return `${open}>${svg.slice(root.end, close)}</svg>`;
}

/** favicon.svg for an SVG picture: the background shape with the picture nested inside. */
export function imageSvg(layout: Layout, source: string, fit: Fit): string {
	return svgDocument(layout, nestSvg(source, layout.content, fit), true);
}

// ----- site.webmanifest and the HTML snippet -----

export interface SiteInfo {
	name: string;
	shortName: string;
	themeColor: string;
	backgroundColor: string;
	/** Folder the files are served from, as returned by basePath(). */
	path: string;
}

/** site.webmanifest: names, colours and the Android icons, including the maskable one. */
export function webManifest(site: SiteInfo): string {
	const manifest: Record<string, unknown> = {};
	if (site.name.trim()) manifest.name = site.name.trim();
	if (site.shortName.trim() || site.name.trim())
		manifest.short_name = site.shortName.trim() || site.name.trim();
	manifest.icons = [
		{ src: `${site.path}android-chrome-192x192.png`, sizes: '192x192', type: 'image/png' },
		{ src: `${site.path}android-chrome-512x512.png`, sizes: '512x512', type: 'image/png' },
		{
			src: `${site.path}maskable-icon-512x512.png`,
			sizes: '512x512',
			type: 'image/png',
			purpose: 'maskable',
		},
	];
	manifest.theme_color = site.themeColor;
	manifest.background_color = site.backgroundColor;
	manifest.display = 'standalone';
	return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The tags for the page's <head>. favicon.svg is listed only when there is one. */
export function htmlSnippet(site: SiteInfo, hasSvg: boolean): string {
	const href = (file: string) => escapeXml(`${site.path}${file}`);
	return [
		`<link rel="icon" href="${href('favicon.ico')}" sizes="16x16 32x32 48x48">`,
		...(hasSvg ? [`<link rel="icon" href="${href('favicon.svg')}" type="image/svg+xml">`] : []),
		`<link rel="icon" href="${href('favicon-32x32.png')}" type="image/png" sizes="32x32">`,
		`<link rel="icon" href="${href('favicon-16x16.png')}" type="image/png" sizes="16x16">`,
		`<link rel="apple-touch-icon" href="${href('apple-touch-icon.png')}" sizes="180x180">`,
		`<link rel="manifest" href="${href('site.webmanifest')}">`,
		`<meta name="theme-color" content="${site.themeColor}">`,
	].join('\n');
}
