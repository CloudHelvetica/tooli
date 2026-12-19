import { describe, expect, it } from 'vitest';
import { parseUserAgent } from './logic';

describe('user-agent', () => {
	it('parses Chrome on Windows', () => {
		const r = parseUserAgent(
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		);
		expect(r.browser).toEqual({ name: 'Chrome', version: '131.0.0.0' });
		expect(r.os).toEqual({ name: 'Windows', version: '10 or 11' });
		expect(r.engine?.name).toBe('Blink');
		expect(r.device.type).toBe('desktop');
		expect(r.bot).toBeNull();
	});
	it('parses Safari on iPhone', () => {
		const r = parseUserAgent(
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
		);
		expect(r.browser).toEqual({ name: 'Safari', version: '18.1' });
		expect(r.os).toEqual({ name: 'iOS', version: '18.1' });
		expect(r.engine?.name).toBe('WebKit');
		expect(r.device).toEqual({ type: 'mobile', vendor: 'Apple', model: 'iPhone' });
	});
	it('parses Chrome on iOS and notes WebKit', () => {
		const r = parseUserAgent(
			'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
		);
		expect(r.browser?.name).toBe('Chrome');
		expect(r.engine?.name).toBe('WebKit');
		expect(r.notes.join(' ')).toMatch(/WebKit/);
	});
	it('parses Firefox, Edge, Samsung and Android models', () => {
		expect(
			parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0').engine,
		).toEqual({
			name: 'Gecko',
			version: '133.0',
		});
		expect(
			parseUserAgent(
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86',
			).browser?.name,
		).toBe('Edge');
		const s = parseUserAgent(
			'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
		);
		expect(s.browser?.name).toBe('Samsung Internet');
		expect(s.device).toEqual({ type: 'mobile', vendor: 'Samsung', model: 'SM-S918B' });
		const tab = parseUserAgent(
			'Mozilla/5.0 (Linux; Android 13; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
		);
		expect(tab.device.type).toBe('tablet');
		expect(tab.device.vendor).toBe('Google');
	});
	it('detects bots and CLI clients', () => {
		const g = parseUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)');
		expect(g.bot).toBe('Googlebot');
		expect(g.device.type).toBe('bot');
		const c = parseUserAgent('curl/8.5.0');
		expect(c.bot).toBe('curl');
		expect(c.browser).toEqual({ name: 'curl', version: '8.5.0' });
	});
	it('rejects empty input', () => {
		expect(() => parseUserAgent('  ')).toThrow();
	});
});
