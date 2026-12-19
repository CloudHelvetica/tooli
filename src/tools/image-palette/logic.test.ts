import { describe, expect, it } from 'vitest';
import { colourName, exportPalette, extractPalette, samplePixels } from './logic';

/** An image made of solid blocks: [r, g, b, pixelCount][]. */
function blocks(...parts: [number, number, number, number][]): Uint8ClampedArray {
	const total = parts.reduce((n, p) => n + p[3], 0);
	const data = new Uint8ClampedArray(total * 4);
	let o = 0;
	for (const [r, g, b, n] of parts) {
		for (let i = 0; i < n; i++, o += 4) data.set([r, g, b, 255], o);
	}
	return data;
}

describe('extractPalette', () => {
	it('finds solid colours and their shares, most common first', () => {
		const palette = extractPalette(blocks([255, 0, 0, 600], [0, 0, 255, 300], [255, 255, 255, 100]), 3);
		expect(palette.map((s) => [s.color.r, s.color.g, s.color.b])).toEqual([
			[255, 0, 0],
			[0, 0, 255],
			[255, 255, 255],
		]);
		expect(palette.map((s) => Math.round(s.share * 10))).toEqual([6, 3, 1]);
	});
	it('groups near shades together', () => {
		const palette = extractPalette(blocks([200, 10, 10, 500], [205, 12, 8, 500], [10, 10, 200, 500]), 2);
		expect(palette).toHaveLength(2);
		expect(palette[0].share).toBeCloseTo(2 / 3, 2);
	});
	it('returns fewer colours than asked when the image has fewer', () => {
		expect(extractPalette(blocks([1, 2, 3, 50]), 6)).toHaveLength(1);
	});
	it('ignores transparent pixels', () => {
		const data = blocks([0, 255, 0, 10]);
		for (let i = 3; i < data.length; i += 4) data[i] = 0;
		expect(samplePixels(data)).toEqual([]);
		expect(extractPalette(data)).toEqual([]);
	});
});

describe('colourName', () => {
	it('names colours roughly', () => {
		expect(colourName({ r: 255, g: 0, b: 0, a: 1 })).toBe('Red');
		expect(colourName({ r: 20, g: 30, b: 120, a: 1 })).toBe('Dark blue');
		expect(colourName({ r: 128, g: 128, b: 128, a: 1 })).toBe('Grey');
		expect(colourName({ r: 250, g: 250, b: 250, a: 1 })).toBe('White');
		expect(colourName({ r: 120, g: 70, b: 20, a: 1 })).toBe('Brown');
	});
});

describe('exportPalette', () => {
	const swatches = [
		{ color: { r: 255, g: 0, b: 0, a: 1 }, share: 0.5 },
		{ color: { r: 250, g: 5, b: 5, a: 1 }, share: 0.3 },
		{ color: { r: 0, g: 0, b: 0, a: 1 }, share: 0.2 },
	];
	it('writes each format with unique names', () => {
		expect(exportPalette(swatches, 'hex')).toBe('#ff0000\n#fa0505\n#000000');
		expect(exportPalette(swatches, 'css')).toBe(
			':root {\n\t--color-red: #ff0000;\n\t--color-red-2: #fa0505;\n\t--color-black: #000000;\n}',
		);
		expect(exportPalette(swatches, 'scss').split('\n')[0]).toBe('$color-red: #ff0000;');
		expect(exportPalette(swatches, 'tailwind')).toMatch(/^@theme \{/);
		expect(JSON.parse(exportPalette(swatches, 'json'))[2]).toEqual({
			name: 'black',
			hex: '#000000',
			share: 0.2,
		});
	});
});
