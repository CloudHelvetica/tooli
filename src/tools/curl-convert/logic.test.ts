import { describe, expect, it } from 'vitest';
import { parseCurl, shellWords, toFetch, toGo, toPython } from './logic';

const CHROME = `curl 'https://api.example.com/v1/items?limit=10' \\
  -H 'accept: application/json' \\
  -H 'authorization: Bearer abc123' \\
  -H 'content-type: application/json' \\
  --data-raw '{"name":"Widget","tags":["a","b"],"price":9.5}' \\
  --compressed`;

describe('shellWords', () => {
	it('handles quotes and escapes', () => {
		expect(shellWords(`curl -H "X-A: \\"q\\"" 'it''s' a\\ b $'x\\ny'`)).toEqual([
			'curl',
			'-H',
			'X-A: "q"',
			'its',
			'a b',
			'x\ny',
		]);
		expect(() => shellWords(`curl 'oops`)).toThrow(/never closed/);
	});
});

describe('parseCurl', () => {
	it('parses a Chrome "Copy as cURL"', () => {
		const r = parseCurl(CHROME);
		expect(r.method).toBe('POST');
		expect(r.url).toBe('https://api.example.com/v1/items?limit=10');
		expect(r.headers).toHaveLength(3);
		expect(r.body).toContain('"Widget"');
	});
	it('handles -G, -u, -F, -X, -k, combined flags and missing scheme', () => {
		const g = parseCurl('curl -G example.com/search -d q=cats -d page=2');
		expect(g.method).toBe('GET');
		expect(g.url).toBe('http://example.com/search?q=cats&page=2');
		const u = parseCurl('curl -sSLk -u admin:secret -XDELETE https://x.test/a/1');
		expect(u.method).toBe('DELETE');
		expect(u.auth).toEqual({ user: 'admin', password: 'secret' });
		expect(u.insecure && u.followRedirects).toBe(true);
		const f = parseCurl('curl -F name=Bob -F photo=@me.jpg https://x.test/upload');
		expect(f.method).toBe('POST');
		expect(f.form).toEqual([
			['name', 'Bob'],
			['photo', '@me.jpg'],
		]);
		const j = parseCurl(`curl --json '{"a":1}' https://x.test`);
		expect(j.headers).toContainEqual(['Content-Type', 'application/json']);
		expect(parseCurl('curl -I https://x.test').method).toBe('HEAD');
	});
	it('rejects non-curl input', () => {
		expect(() => parseCurl('wget https://x')).toThrow(/start with curl/);
		expect(() => parseCurl('curl -s')).toThrow(/no URL/);
		expect(() => parseCurl('')).toThrow();
	});
});

describe('code', () => {
	it('writes fetch', () => {
		const code = toFetch(parseCurl(CHROME));
		expect(code).toContain('await fetch("https://api.example.com/v1/items?limit=10", {');
		expect(code).toContain('method: "POST"');
		expect(code).toContain('body: JSON.stringify({');
		expect(code).toContain('"name": "Widget"');
	});
	it('writes Python', () => {
		const code = toPython(parseCurl(CHROME));
		expect(code).toContain('json_data = {');
		expect(code).toContain(
			'response = requests.post("https://api.example.com/v1/items?limit=10", headers=headers, json=json_data)',
		);
		expect(code).not.toContain('"content-type"');
		const auth = toPython(parseCurl('curl -k -u a:b https://x.test'));
		expect(auth).toContain('auth=("a", "b"), verify=False');
		expect(toPython(parseCurl('curl -X PURGE https://x.test'))).toContain('requests.request("PURGE", ');
		expect(toPython(parseCurl(`curl --json '{"ok":true,"n":null}' https://x.test`))).toContain('"ok": True');
	});
	it('writes Go', () => {
		const code = toGo(parseCurl(CHROME));
		expect(code).toContain(
			'http.NewRequest("POST", "https://api.example.com/v1/items?limit=10", strings.NewReader(',
		);
		expect(code).toContain('\t"strings"');
		const k = toGo(parseCurl('curl -k -F f=@a/b.txt https://x.test'));
		expect(k).toContain('"crypto/tls"');
		expect(k).toContain('w.CreateFormFile("f", "b.txt")');
		const imports = k.slice(k.indexOf('import (') + 9, k.indexOf(')'));
		expect(
			imports
				.trim()
				.split('\n')
				.map((l) => l.trim()),
		).toEqual(
			[
				...imports
					.trim()
					.split('\n')
					.map((l) => l.trim()),
			].sort(),
		);
	});
});
