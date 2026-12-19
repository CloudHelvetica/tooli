import { describe, expect, it } from 'vitest';
import { barcodeSvg, code128, code39, ean13, ean8, gs1CheckDigit, upcA } from './logic';

const str = (m: boolean[]) => m.map((b) => (b ? '1' : '0')).join('');

describe('barcode', () => {
	it('computes GS1 check digits', () => {
		expect(gs1CheckDigit('590123412345')).toBe(7);
		expect(gs1CheckDigit('03600029145')).toBe(2);
		expect(gs1CheckDigit('9638507')).toBe(4);
		expect(gs1CheckDigit('978030640615')).toBe(7);
	});
	it('encodes EAN-13', () => {
		const b = ean13('590123412345');
		expect(b.text).toBe('5901234123457');
		expect(b.modules).toHaveLength(95);
		expect(str(b.modules).startsWith('101')).toBe(true);
		expect(str(b.modules).slice(45, 50)).toBe('01010');
		expect(() => ean13('5901234123450')).toThrow(/check digit should be 7/);
		expect(() => ean13('12ab')).toThrow(/digits only/);
		expect(() => ean13('123')).toThrow(/12 digits/);
	});
	it('encodes UPC-A and EAN-8', () => {
		const u = upcA('036000291452');
		expect(u.modules).toHaveLength(95);
		// UPC-A 036000291452 is EAN-13 0036000291452: same bars.
		expect(str(u.modules)).toBe(str(ean13('0036000291452').modules));
		const e = ean8('9638507');
		expect(e.text).toBe('96385074');
		expect(e.modules).toHaveLength(67);
	});
	it('encodes Code 128', () => {
		// "Hi" in set B: start B (104), H (40), i (73), check (104 + 40 + 146) % 103 = 84, stop.
		const b = code128('Hi');
		expect(b.modules).toHaveLength(11 * 4 + 13);
		expect(str(b.modules)).toBe(
			['11010010000', '11000101000', '10000110100', '10011110100', '1100011101011'].join(''),
		);
		// Digits use set C: "123456" → start C + 3 pairs + check + stop.
		expect(code128('123456').modules).toHaveLength(11 * 5 + 13);
		expect(() => code128('é')).toThrow(/ASCII/);
		expect(() => code128('')).toThrow();
	});
	it('switches to set C inside text for long digit runs', () => {
		// "AB" + 4 digits: start B, A, B, code C, 12, 34, check, stop.
		expect(code128('AB1234').modules).toHaveLength(11 * 7 + 13);
		// Only 3 digits stay in set B.
		expect(code128('AB123').modules).toHaveLength(11 * 7 + 13);
	});
	it('encodes Code 39', () => {
		const b = code39('ab-1');
		expect(b.text).toBe('AB-1');
		expect(b.modules).toHaveLength(6 * 12 + 5);
		expect(() => code39('a*b')).toThrow();
		expect(() => code39('é')).toThrow();
	});
	it('renders SVG', () => {
		const svg = barcodeSvg(ean13('590123412345'), 'ean13', { scale: 2, height: 60, showText: true });
		expect(svg).toContain('<svg');
		expect(svg).toContain('>5<');
		expect(svg).toContain('>901234<');
		expect(svg).toContain('>123457<');
		const plain = barcodeSvg(code128('A&B'), 'code128', { scale: 1, height: 40, showText: true });
		expect(plain).toContain('A&amp;B');
	});
});
