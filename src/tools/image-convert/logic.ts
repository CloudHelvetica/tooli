/** Pure helpers for the image converter: formats, target sizes, names. Decoding and encoding happen in the browser. */
import { withExtension } from '~/lib/file-utils';
import { FORMATS, type OutputFormat } from '~/lib/image-encode';

export { encoderQuality, FORMATS, type OutputFormat } from '~/lib/image-encode';
export type FormatChoice = OutputFormat | 'same';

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

const TYPES_BY_EXTENSION: Record<string, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	avif: 'image/avif',
	heic: 'image/heic',
	heif: 'image/heif',
	jxl: 'image/jxl',
	gif: 'image/gif',
	bmp: 'image/bmp',
	svg: 'image/svg+xml',
};

/** The file's type, guessed from its extension when the browser doesn't know it (often HEIC on Windows). */
export function sourceType(name: string, type: string): string {
	if (type) return type;
	const ext = name.toLowerCase().split('.').pop() ?? '';
	return TYPES_BY_EXTENSION[ext] ?? '';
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

export function outputName(name: string, format: OutputFormat): string {
	return withExtension(name, FORMATS[format].ext);
}
