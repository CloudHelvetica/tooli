import { describe, expect, it } from 'vitest';
import { matrixToPath, matrixToSvg, qrMatrix } from './logic';

describe('qr-code', () => {
	it('encodes short text as a version 1 code with the requested border', () => {
		const qr = qrMatrix('hello', 'L', 2);
		expect(qr.version).toBe(1);
		expect(qr.size).toBe(21 + 4);
		expect(qr.modules).toHaveLength(qr.size);
		expect(qr.modules.every((row) => row.length === qr.size)).toBe(true);
		// Quiet zone is light, finder pattern corner is dark.
		expect(qr.modules[0]?.some(Boolean)).toBe(false);
		expect(qr.modules[2]?.[2]).toBe(true);
	});

	it('supports a zero border', () => {
		const qr = qrMatrix('hello', 'L', 0);
		expect(qr.size).toBe(21);
		expect(qr.modules[0]?.[0]).toBe(true);
	});

	it('needs a bigger code for higher error correction', () => {
		const text = 'https://example.com/some/fairly/long/path?with=query&and=more';
		expect(qrMatrix(text, 'H').version).toBeGreaterThan(qrMatrix(text, 'L').version);
	});

	it('merges horizontal runs into path segments', () => {
		expect(
			matrixToPath([
				[true, true, false],
				[false, false, true],
			]),
		).toBe('M0 0h2v1h-2zM2 1h1v1h-1z');
		expect(matrixToPath([[false]])).toBe('');
	});

	it('builds a black-on-white svg', () => {
		const svg = matrixToSvg(qrMatrix('hi', 'M', 1), 4);
		expect(svg).toContain('viewBox="0 0 23 23"');
		expect(svg).toContain('width="92"');
		expect(svg).toContain('fill="#fff"');
		expect(svg).toContain('fill="#000"');
	});

	it('rejects empty text, bad borders and oversized data', () => {
		expect(() => qrMatrix('')).toThrow(/Enter some text/);
		expect(() => qrMatrix('x', 'M', -1)).toThrow(/Border/);
		expect(() => qrMatrix('x', 'M', 1.5)).toThrow(/Border/);
		expect(() => qrMatrix('x'.repeat(5000), 'H')).toThrow(/too much data/);
	});
});
