import { encode } from 'uqr';

export type EccLevel = 'L' | 'M' | 'Q' | 'H';

export interface QrMatrix {
	/** Modules per side, including the quiet-zone border. */
	size: number;
	/** QR version (1–40). */
	version: number;
	/** `modules[y][x]` is true for a dark module. */
	modules: boolean[][];
}

export const MAX_BORDER = 10;

/** Encode text as a QR code matrix. `border` is the quiet zone in modules (0–10). */
export function qrMatrix(text: string, ecc: EccLevel = 'M', border = 2): QrMatrix {
	if (text === '') throw new Error('Enter some text or a URL to encode.');
	if (!Number.isInteger(border) || border < 0 || border > MAX_BORDER) {
		throw new Error(`Border must be a whole number between 0 and ${MAX_BORDER}.`);
	}
	try {
		const qr = encode(text, { ecc, border });
		return { size: qr.size, version: qr.version, modules: qr.data };
	} catch {
		throw new Error(
			`That is too much data for a QR code at error-correction level ${ecc}. Shorten the text or lower the level.`,
		);
	}
}

/** SVG path data covering every dark module (one unit per module, horizontal runs merged). */
export function matrixToPath(modules: boolean[][]): string {
	const parts: string[] = [];
	modules.forEach((row, y) => {
		let x = 0;
		while (x < row.length) {
			if (!row[x]) {
				x++;
				continue;
			}
			const start = x;
			while (x < row.length && row[x]) x++;
			parts.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
		}
	});
	return parts.join('');
}

/** A standalone black-on-white SVG document. Built only from the matrix, never from user text. */
export function matrixToSvg(matrix: QrMatrix, pixelSize = 10): string {
	const px = matrix.size * pixelSize;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${matrix.size} ${matrix.size}" shape-rendering="crispEdges">` +
		`<rect width="${matrix.size}" height="${matrix.size}" fill="#fff"/>` +
		`<path d="${matrixToPath(matrix.modules)}" fill="#000"/>` +
		'</svg>\n'
	);
}
