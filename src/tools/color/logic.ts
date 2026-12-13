/** sRGB colour: channels 0–255 (may be fractional until formatted), alpha 0–1. */
export interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

export interface Hsl {
	/** Hue in degrees, 0–360. */
	h: number;
	/** Saturation and lightness, 0–100. */
	s: number;
	l: number;
}

export interface Oklch {
	/** Lightness 0–1, chroma (≈0–0.4), hue in degrees. */
	l: number;
	c: number;
	h: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const round = (n: number, digits = 0) => {
	const f = 10 ** digits;
	const r = Math.round(n * f) / f;
	return Object.is(r, -0) ? 0 : r;
};

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/;

function num(token: string, what: string): number {
	if (!NUMBER.test(token)) throw new Error(`"${token}" is not a valid ${what}.`);
	return Number(token);
}

function parseAlpha(token: string | undefined): number {
	if (token === undefined) return 1;
	const value = token.endsWith('%')
		? num(token.slice(0, -1), 'alpha value') / 100
		: num(token, 'alpha value');
	return clamp(value, 0, 1);
}

function parseHue(token: string): number {
	const match = /^(.*?)(deg|rad|grad|turn)?$/.exec(token);
	const value = num(match?.[1] ?? token, 'hue');
	const unit = match?.[2] ?? 'deg';
	const degrees =
		unit === 'rad'
			? (value * 180) / Math.PI
			: unit === 'grad'
				? value * 0.9
				: unit === 'turn'
					? value * 360
					: value;
	return ((degrees % 360) + 360) % 360;
}

function parseHex(hex: string): Rgba {
	if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) {
		throw new Error('Hex colors need 3, 4, 6 or 8 hex digits, e.g. #5b5bd6.');
	}
	const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
	const byte = (i: number) => parseInt(full.slice(i, i + 2), 16);
	return { r: byte(0), g: byte(2), b: byte(4), a: full.length === 8 ? byte(6) / 255 : 1 };
}

/** Split the inside of `rgb(…)` / `hsl(…)` — comma or space separated, optional `/ alpha`. */
function args(body: string, fn: string): string[] {
	const parts = body.replace(/[,/]/g, ' ').trim().split(/\s+/).filter(Boolean);
	if (parts.length < 3 || parts.length > 4) {
		throw new Error(`${fn}() needs 3 values plus an optional alpha, but got ${parts.length}.`);
	}
	return parts;
}

/**
 * Parse a CSS colour: hex (#rgb, #rgba, #rrggbb, #rrggbbaa — "#" optional),
 * rgb()/rgba() or hsl()/hsla() in legacy comma or modern space syntax.
 */
export function parseColor(input: string): Rgba {
	const text = input.trim().toLowerCase();
	if (!text) throw new Error('Enter a color, e.g. #5b5bd6, rgb(91 91 214) or hsl(240 60% 60%).');

	if (text.startsWith('#') || /^[0-9a-f]+$/.test(text)) return parseHex(text.replace(/^#/, ''));

	const fn = /^(rgba?|hsla?)\((.*)\)$/.exec(text);
	if (!fn) throw new Error(`Could not read "${input.trim()}" as a hex, rgb() or hsl() color.`);
	const name = fn[1]!;
	const [a = '', b = '', c = '', alpha] = args(fn[2]!, name);

	if (name.startsWith('rgb')) {
		const channel = (token: string) =>
			clamp(
				token.endsWith('%') ? (num(token.slice(0, -1), 'RGB value') / 100) * 255 : num(token, 'RGB value'),
				0,
				255,
			);
		return { r: channel(a), g: channel(b), b: channel(c), a: parseAlpha(alpha) };
	}
	const percent = (token: string, what: string) => clamp(num(token.replace(/%$/, ''), what), 0, 100);
	const rgb = hslToRgb({ h: parseHue(a), s: percent(b, 'saturation'), l: percent(c, 'lightness') });
	return { ...rgb, a: parseAlpha(alpha) };
}

export function hslToRgb({ h, s, l }: Hsl): Rgba {
	const sat = s / 100;
	const light = l / 100;
	const k = (n: number) => (n + h / 30) % 12;
	const amp = sat * Math.min(light, 1 - light);
	const f = (n: number) => 255 * (light - amp * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
	return { r: f(0), g: f(8), b: f(4), a: 1 };
}

export function rgbToHsl({ r, g, b }: Rgba): Hsl {
	const [rn, gn, bn] = [r / 255, g / 255, b / 255];
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const delta = max - min;
	const l = (max + min) / 2;
	if (delta === 0) return { h: 0, s: 0, l: l * 100 };
	const s = delta / (1 - Math.abs(2 * l - 1));
	let h: number;
	if (max === rn) h = ((gn - bn) / delta) % 6;
	else if (max === gn) h = (bn - rn) / delta + 2;
	else h = (rn - gn) / delta + 4;
	return { h: (h * 60 + 360) % 360, s: s * 100, l: l * 100 };
}

/** sRGB channel (0–255) → linear light (0–1). */
function toLinear(channel: number): number {
	const c = channel / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB → OKLab → OKLCH (Björn Ottosson's matrices). */
export function rgbToOklch({ r, g, b }: Rgba): Oklch {
	const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
	const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
	const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
	const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const c = Math.hypot(A, B);
	// Hue is meaningless for greys; report 0 instead of floating-point noise.
	const h = c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
	return { l: L, c: c < 1e-4 ? 0 : c, h };
}

const hex2 = (n: number) =>
	Math.round(clamp(n, 0, 255))
		.toString(16)
		.padStart(2, '0');

/** `#rrggbb`, or `#rrggbbaa` when the colour is translucent (unless `alpha` is false). */
export function toHex(color: Rgba, alpha = true): string {
	const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
	return alpha && color.a < 1 ? base + hex2(color.a * 255) : base;
}

const alphaSuffix = (a: number) => (a < 1 ? ` / ${round(a, 3)}` : '');

export function toRgbString(color: Rgba): string {
	return `rgb(${round(color.r)} ${round(color.g)} ${round(color.b)}${alphaSuffix(color.a)})`;
}

export function toHslString(color: Rgba): string {
	const { h, s, l } = rgbToHsl(color);
	return `hsl(${round(h, 1) % 360} ${round(s, 1)}% ${round(l, 1)}%${alphaSuffix(color.a)})`;
}

export function toOklchString(color: Rgba): string {
	const { l, c, h } = rgbToOklch(color);
	return `oklch(${round(l * 100, 2)}% ${round(c, 4)} ${round(h, 2) % 360}${alphaSuffix(color.a)})`;
}

/** WCAG 2 relative luminance (alpha is ignored). */
export function luminance({ r, g, b }: Rgba): number {
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio between two colours, from 1 to 21. */
export function contrastRatio(a: Rgba, b: Rgba): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (hi + 0.05) / (lo + 0.05);
}

export interface WcagResult {
	ratio: number;
	/** Normal text ≥ 4.5 */
	aa: boolean;
	/** Normal text ≥ 7 */
	aaa: boolean;
	/** Large text (≥ 18pt, or 14pt bold) ≥ 3 */
	aaLarge: boolean;
}

export function wcag(a: Rgba, b: Rgba): WcagResult {
	const ratio = contrastRatio(a, b);
	return { ratio, aa: ratio >= 4.5, aaa: ratio >= 7, aaLarge: ratio >= 3 };
}

export const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
export const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
