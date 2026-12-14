import { describe, expect, it } from 'vitest';
import { encoderQuality, fitWithin, outputName, parseDimension, resolveFormat, sourceType } from './logic';

describe('resolveFormat', () => {
	it('uses the chosen format', () => {
		expect(resolveFormat('webp', 'image/png')).toBe('webp');
	});

	it('keeps formats browsers can write and falls back for the rest', () => {
		expect(resolveFormat('same', 'image/jpeg')).toBe('jpeg');
		expect(resolveFormat('same', 'image/webp')).toBe('webp');
		expect(resolveFormat('same', 'image/png')).toBe('png');
		expect(resolveFormat('same', 'image/avif')).toBe('jpeg');
		expect(resolveFormat('same', 'image/gif')).toBe('png');
		expect(resolveFormat('same', 'image/svg+xml')).toBe('png');
		expect(resolveFormat('same', '')).toBe('png');
	});
});

describe('parseDimension', () => {
	it('treats empty as no limit', () => {
		expect(parseDimension('', 'Max width')).toBeUndefined();
		expect(parseDimension('  ', 'Max width')).toBeUndefined();
	});

	it('accepts whole pixel counts', () => {
		expect(parseDimension('1920', 'Max width')).toBe(1920);
	});

	it('rejects anything else', () => {
		expect(() => parseDimension('12.5', 'Max width')).toThrow('Max width must be a whole number');
		expect(() => parseDimension('0', 'Max height')).toThrow('Max height');
		expect(() => parseDimension('abc', 'Max width')).toThrow();
		expect(() => parseDimension('20000', 'Max width')).toThrow();
	});
});

describe('fitWithin', () => {
	it('never upscales', () => {
		expect(fitWithin(800, 600, 1920, 1080)).toEqual({ width: 800, height: 600 });
		expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
	});

	it('fits the tighter limit and keeps the aspect ratio', () => {
		expect(fitWithin(4032, 3024, 1920)).toEqual({ width: 1920, height: 1440 });
		expect(fitWithin(4032, 3024, undefined, 1000)).toEqual({ width: 1333, height: 1000 });
		expect(fitWithin(3024, 4032, 1920, 1920)).toEqual({ width: 1440, height: 1920 });
	});

	it('keeps at least one pixel', () => {
		expect(fitWithin(10000, 10, 100)).toEqual({ width: 100, height: 1 });
	});
});

describe('encoderQuality and outputName', () => {
	it('clamps quality to 1–100%', () => {
		expect(encoderQuality(80)).toBe(0.8);
		expect(encoderQuality(0)).toBe(0.01);
		expect(encoderQuality(250)).toBe(1);
		expect(encoderQuality(Number.NaN)).toBe(0.8);
	});

	it('swaps the extension', () => {
		expect(outputName('holiday.HEIC', 'jpeg')).toBe('holiday.jpg');
		expect(outputName('logo.svg', 'png')).toBe('logo.png');
		expect(outputName('scan', 'webp')).toBe('scan.webp');
	});
});

describe('sourceType', () => {
	it('trusts the browser when it knows the type', () => {
		expect(sourceType('photo.heic', 'image/heif')).toBe('image/heif');
	});

	it('guesses from the extension when the type is empty', () => {
		expect(sourceType('IMG_0001.HEIC', '')).toBe('image/heic');
		expect(sourceType('scan.jpeg', '')).toBe('image/jpeg');
		expect(sourceType('notes', '')).toBe('');
		expect(sourceType('archive.zip', '')).toBe('');
	});

	it('keeps HEIC photos lossy when keeping the format', () => {
		expect(resolveFormat('same', sourceType('IMG_0001.HEIC', ''))).toBe('jpeg');
	});
});
