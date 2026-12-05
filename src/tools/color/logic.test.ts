import { describe, expect, it } from 'vitest';
import {
	BLACK,
	contrastRatio,
	parseColor,
	rgbToOklch,
	toHex,
	toHslString,
	toOklchString,
	toRgbString,
	wcag,
	WHITE,
} from './logic';

describe('color', () => {
	it('parses every hex form', () => {
		expect(parseColor('#f80')).toEqual({ r: 255, g: 136, b: 0, a: 1 });
		expect(parseColor('#FF8800')).toEqual({ r: 255, g: 136, b: 0, a: 1 });
		expect(parseColor('ff8800')).toEqual({ r: 255, g: 136, b: 0, a: 1 });
		expect(parseColor('#ff880080').a).toBeCloseTo(0.502, 3);
		expect(parseColor('#f808').a).toBeCloseTo(0.533, 3);
	});

	it('parses rgb() and rgba() in legacy and modern syntax', () => {
		expect(parseColor('rgb(255, 136, 0)')).toEqual({ r: 255, g: 136, b: 0, a: 1 });
		expect(parseColor('RGB(255 136 0 / 50%)')).toEqual({ r: 255, g: 136, b: 0, a: 0.5 });
		expect(parseColor('rgba(100%, 0%, 0%, .25)')).toEqual({ r: 255, g: 0, b: 0, a: 0.25 });
		expect(parseColor('rgb(300, -5, 0)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
	});

	it('parses hsl() and hsla()', () => {
		expect(toHex(parseColor('hsl(0, 100%, 50%)'))).toBe('#ff0000');
		expect(toHex(parseColor('hsl(120deg 100% 25%)'))).toBe('#008000');
		expect(toHex(parseColor('hsl(0.5turn 100% 50%)'))).toBe('#00ffff');
		expect(toHex(parseColor('hsla(240, 100%, 50%, 0.5)'))).toBe('#0000ff80');
		expect(toHex(parseColor('hsl(-120 100% 50%)'))).toBe('#0000ff');
	});

	it('rejects invalid colors', () => {
		expect(() => parseColor('')).toThrow(/Enter a color/);
		expect(() => parseColor('#12')).toThrow(/3, 4, 6 or 8 hex digits/);
		expect(() => parseColor('#ggg')).toThrow(/hex digits/);
		expect(() => parseColor('rgb(1, 2)')).toThrow(/needs 3 values/);
		expect(() => parseColor('rgb(a, b, c)')).toThrow(/not a valid RGB value/);
		expect(() => parseColor('tomato')).toThrow(/Could not read/);
	});

	it('formats HEX, RGB and HSL', () => {
		const c = parseColor('#5b5bd6');
		expect(toHex(c)).toBe('#5b5bd6');
		expect(toRgbString(c)).toBe('rgb(91 91 214)');
		expect(toHslString(c)).toBe('hsl(240 60% 59.8%)');
		expect(toHslString(parseColor('#808080'))).toBe('hsl(0 0% 50.2%)');
		expect(toRgbString(parseColor('#ff000080'))).toBe('rgb(255 0 0 / 0.502)');
		expect(toHex(parseColor('#ff000080'), false)).toBe('#ff0000');
	});

	it('converts sRGB to OKLCH', () => {
		const red = rgbToOklch(parseColor('#ff0000'));
		expect(red.l).toBeCloseTo(0.628, 3);
		expect(red.c).toBeCloseTo(0.2577, 3);
		expect(red.h).toBeCloseTo(29.23, 1);
		const blue = rgbToOklch(parseColor('#0000ff'));
		expect(blue.l).toBeCloseTo(0.452, 3);
		expect(blue.c).toBeCloseTo(0.3132, 3);
		expect(blue.h).toBeCloseTo(264.05, 1);
		expect(toOklchString(WHITE)).toBe('oklch(100% 0 0)');
		expect(toOklchString(BLACK)).toBe('oklch(0% 0 0)');
		expect(toOklchString(parseColor('#00ff0080'))).toBe('oklch(86.64% 0.2948 142.5 / 0.502)');
	});

	it('computes WCAG contrast', () => {
		expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 5);
		expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 5);
		expect(contrastRatio(WHITE, WHITE)).toBe(1);
		// #767676 is the lightest grey that passes AA on white.
		const grey = wcag(parseColor('#767676'), WHITE);
		expect(grey.ratio).toBeCloseTo(4.54, 2);
		expect(grey).toMatchObject({ aa: true, aaa: false, aaLarge: true });
		expect(wcag(parseColor('#777777'), WHITE).aa).toBe(false);
	});
});
