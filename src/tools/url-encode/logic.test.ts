import { describe, expect, it } from 'vitest';
import { decodeUrl, encodeUrl, parseUrl } from './logic';

describe('url-encode', () => {
	it('encodes everything in component mode', () => {
		expect(encodeUrl('a b&c=d/é?')).toBe('a%20b%26c%3Dd%2F%C3%A9%3F');
		expect(encodeUrl('')).toBe('');
	});

	it('keeps URL structure in URI mode', () => {
		expect(encodeUrl('https://example.com/a b?q=é&x=1#frag', false)).toBe(
			'https://example.com/a%20b?q=%C3%A9&x=1#frag',
		);
	});

	it('round-trips unicode', () => {
		const text = 'héllo wörld 👋 日本語 & more';
		expect(decodeUrl(encodeUrl(text))).toBe(text);
		expect(decodeUrl(encodeUrl(text, false), false)).toBe(text);
	});

	it('leaves structural escapes alone when decoding in URI mode', () => {
		expect(decodeUrl('a%20b%2Fc%3Fd', false)).toBe('a b%2Fc%3Fd');
		expect(decodeUrl('a%20b%2Fc%3Fd', true)).toBe('a b/c?d');
	});

	it('rejects malformed escapes and lone surrogates', () => {
		expect(() => decodeUrl('100%')).toThrow(/malformed percent-escape/);
		expect(() => decodeUrl('%E0%A4%A')).toThrow(/malformed percent-escape/);
		expect(() => encodeUrl('\uD800')).toThrow(/unpaired surrogate/);
	});

	it('parses an absolute URL into parts', () => {
		const parts = parseUrl('  https://example.com:8443/a%20b/c?q=hello%20world&tag=a&tag=b&empty#top ');
		expect(parts).toEqual({
			protocol: 'https:',
			host: 'example.com',
			port: '8443',
			path: '/a%20b/c',
			hash: '#top',
			params: [
				{ key: 'q', value: 'hello world' },
				{ key: 'tag', value: 'a' },
				{ key: 'tag', value: 'b' },
				{ key: 'empty', value: '' },
			],
		});
	});

	it('returns null for anything that is not an absolute URL', () => {
		expect(parseUrl('')).toBeNull();
		expect(parseUrl('just some text')).toBeNull();
		expect(parseUrl('/relative/path?x=1')).toBeNull();
		expect(parseUrl('note: hello')).toBeNull();
		expect(parseUrl('https%3A%2F%2Fexample.com')).toBeNull();
	});
});
