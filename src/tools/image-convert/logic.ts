/** Pure helpers for the image converter: formats, target sizes, names. Decoding and encoding happen in the browser. */
import { withExtension } from '~/lib/file-utils';

export type OutputFormat = 'jpeg' | 'webp' | 'png';
export type FormatChoice = OutputFormat | 'same';

export const FORMATS: Record<OutputFormat, { mime: string; ext: string; label: string; lossy: boolean }> = {
	jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG', lossy: true },
	webp: { mime: 'image/webp', ext: 'webp', label: 'WebP', lossy: true },
	png: { mime: 'image/png', ext: 'png', label: 'PNG', lossy: false },
};

/** Browsers can encode JPEG, WebP and PNG. Other sources fall back to the closest of these. */
export function resolveFormat(choice: FormatChoice, sourceType: string): OutputFormat {
	if (choice !== 'same') return choice;
	const type = sourceType.toLowerCase();
	if (type === 'image/jpeg' || type === 'image/jpg') return 'jpeg';
	if (type === 'image/webp') return 'webp';
	// Photos in formats browsers can't write stay lossy; graphics (GIF, BMP, SVG, ICO…) become PNG.
	if (['image/avif', 'image/heic', 'image/heif', 'image/jxl'].includes(type)) return 'jpeg';
	return 'png';
}

/** Parse a "max width/height" field: empty means no limit. */
export function parseDimension(text: string, label: string): number | undefined {
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	const n = Number(trimmed);
	if (!Number.isInteger(n) || n < 1 || n > 16384) {
		throw new Error(`${label} must be a whole number of pixels between 1 and 16384.`);
	}
	return n;
}

/** Scale (never up) so the image fits within the limits, keeping its aspect ratio. */
export function fitWithin(
	width: number,
	height: number,
	maxWidth?: number,
	maxHeight?: number,
): { width: number; height: number } {
	const scale = Math.min(1, maxWidth ? maxWidth / width : 1, maxHeight ? maxHeight / height : 1);
	if (scale === 1) return { width, height };
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/** Quality slider (1–100) → the 0–1 value canvas encoders take. */
export function encoderQuality(percent: number): number {
	if (!Number.isFinite(percent)) return 0.8;
	return Math.min(100, Math.max(1, Math.round(percent))) / 100;
}

export function outputName(name: string, format: OutputFormat): string {
	return withExtension(name, FORMATS[format].ext);
}
