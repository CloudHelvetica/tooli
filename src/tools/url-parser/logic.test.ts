import { describe, expect, it } from 'vitest';
import { buildQuery, parseQuery, parseUrl, rebuildUrl, safeDecode } from './logic';

const part = (url: string, label: string) => parseUrl(url).parts.find((p) => p.label === label);

describe('url-parser', () => {
	const SAMPLE =
		'https://user:pa%24%24word@api.example.com:8443/v1/search/caf%C3%A9?q=hello%20world&tags=a&tags=b&debug#results';

	it('breaks a URL into its parts', () => {
		const parsed = parseUrl(SAMPLE);
		expect(parsed.assumed).toBe(false);
		expect(Object.fromEntries(parsed.parts.map((p) => [p.label, p.value]))).toEqual({
			Protocol: 'https:',
			Username: 'user',
			Password: 'pa$$word',
			Hostname: 'api.example.com',
			Port: '8443',
			Path: '/v1/search/caf%C3%A9',
			'Query string': '?q=hello%20world&tags=a&tags=b&debug',
			Fragment: '#results',
			Origin: 'https://api.example.com:8443',
		});
		expect(parsed.segments.map((s) => s.text)).toEqual(['v1', 'search', 'café']);
		expect(parsed.params.map((p) => [p.key, p.value, p.hasEq])).toEqual([
			['q', 'hello world', true],
			['tags', 'a', true],
			['tags', 'b', true],
			['debug', '', false],
		]);
	});

	it('assumes https for bare hosts and host:port', () => {
		expect(parseUrl('example.com/a').assumed).toBe(true);
		expect(part('localhost:3000/x', 'Port')?.value).toBe('3000');
		expect(part('example.com:8080', 'Hostname')?.value).toBe('example.com');
		expect(part('example.com', 'Port')?.note).toBe('default port 443');
	});

	it('keeps non-hierarchical schemes', () => {
		const parsed = parseUrl('mailto:someone@example.com');
		expect(parsed.assumed).toBe(false);
		expect(part('mailto:someone@example.com', 'Origin')?.note).toMatch(/opaque/);
	});

	it('rejects empty and invalid input', () => {
		expect(() => parseUrl('  ')).toThrow(/Enter a URL/);
		expect(() => parseUrl('http://exa mple.com')).toThrow(/not a valid URL/);
		expect(() => parseUrl('[::1')).toThrow(/even after adding https/);
	});

	it('flags malformed percent-encoding instead of failing', () => {
		expect(safeDecode('%E0%A4%A')).toEqual({ text: '%E0%A4%A', malformed: true });
		expect(parseQuery('a=%ZZ')[0]?.malformed).toBe(true);
		expect(parseQuery('a+b=c+d')[0]).toMatchObject({ key: 'a b', value: 'c d' });
	});

	it('rebuilds the query, keeping untouched params verbatim', () => {
		const params = parseQuery('?q=hello%20world&x=1&flag');
		expect(buildQuery(params)).toBe('q=hello%20world&x=1&flag');
		params[1] = { ...params[1]!, value: 'a&b', edited: true };
		params.push({ key: 'new key', value: 'é', raw: '', hasEq: true, edited: true, malformed: false });
		params.push({ key: '', value: '', raw: '', hasEq: true, edited: true, malformed: false });
		expect(buildQuery(params)).toBe('q=hello%20world&x=a%26b&flag&new%20key=%C3%A9');
		expect(rebuildUrl('https://e.com/p?old=1#h', params)).toBe(
			'https://e.com/p?q=hello%20world&x=a%26b&flag&new%20key=%C3%A9#h',
		);
		expect(rebuildUrl('https://e.com/p?old=1#h', [])).toBe('https://e.com/p#h');
	});
});
