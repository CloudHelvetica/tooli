import { describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from './logic';

describe('base64', () => {
	it('round-trips unicode', () => {
		const text = 'héllo wörld 👋 日本語';
		expect(decodeBase64(encodeBase64(text))).toBe(text);
	});

	it('encodes known values', () => {
		expect(encodeBase64('hello')).toBe('aGVsbG8=');
		expect(encodeBase64('')).toBe('');
	});

	it('supports the url-safe alphabet', () => {
		expect(encodeBase64('??>>', true)).toBe('Pz8-Pg');
		expect(decodeBase64('Pz8-Pg')).toBe('??>>');
	});

	it('tolerates whitespace and missing padding', () => {
		expect(decodeBase64('aGVs\nbG8')).toBe('hello');
	});

	it('rejects invalid input', () => {
		expect(() => decodeBase64('not base64!')).toThrow(/not valid Base64/);
		expect(() => decodeBase64('a')).toThrow(/invalid length/);
	});
});
