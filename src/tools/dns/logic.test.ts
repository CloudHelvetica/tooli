import { describe, expect, it } from 'vitest';
import {
	buildQueryUrl,
	formatTtl,
	normalizeDomain,
	parseResponse,
	queryName,
	rcodeName,
	reverseName,
	typeName,
} from './logic';

describe('dns', () => {
	it('normalises pasted URLs and names', () => {
		expect(normalizeDomain('  HTTPS://User@Example.COM:8443/path?q=1#x ')).toBe('example.com');
		expect(normalizeDomain('example.com.')).toBe('example.com');
		expect(normalizeDomain('_dmarc.example.com')).toBe('_dmarc.example.com');
		expect(normalizeDomain('bücher.de')).toBe('xn--bcher-kva.de');
	});

	it('rejects invalid domains', () => {
		expect(() => normalizeDomain('   ')).toThrow(/Enter a domain/);
		expect(() => normalizeDomain('exa mple.com')).toThrow(/not a valid domain label/);
		expect(() => normalizeDomain('a..b')).toThrow(/empty label/);
		expect(() => normalizeDomain('-bad.com')).toThrow(/not a valid domain label/);
		expect(() => normalizeDomain(`${'a'.repeat(64)}.com`)).toThrow(/63 characters/);
	});

	it('builds resolver URLs', () => {
		expect(buildQueryUrl('cloudflare', 'example.com', 'MX')).toBe(
			'https://cloudflare-dns.com/dns-query?name=example.com&type=MX',
		);
		expect(buildQueryUrl('google', 'a b&c', 'TXT')).toBe('https://dns.google/resolve?name=a+b%26c&type=TXT');
	});

	it('maps type and rcode numbers to names', () => {
		expect(typeName(1)).toBe('A');
		expect(typeName(28)).toBe('AAAA');
		expect(typeName(257)).toBe('CAA');
		expect(typeName(65)).toBe('HTTPS');
		expect(typeName(9999)).toBe('TYPE9999');
		expect(rcodeName(0)).toBe('NOERROR');
		expect(rcodeName(3)).toBe('NXDOMAIN');
		expect(rcodeName(42)).toBe('RCODE42');
	});

	it('parses a successful response', () => {
		const result = parseResponse({
			Status: 0,
			AD: true,
			Question: [{ name: 'example.com', type: 15 }],
			Answer: [
				{ name: 'example.com.', type: 15, TTL: 300, data: '10 mail.example.com.' },
				{ name: 'example.com', type: 46, TTL: 300, data: 'sig' },
			],
		});
		expect(result.status).toBe('NOERROR');
		expect(result.ok).toBe(true);
		expect(result.authenticated).toBe(true);
		expect(result.answers).toEqual([
			{ name: 'example.com', type: 'MX', ttl: 300, data: '10 mail.example.com.' },
			{ name: 'example.com', type: 'RRSIG', ttl: 300, data: 'sig' },
		]);
		expect(result.authority).toEqual([]);
	});

	it('parses NXDOMAIN and rejects garbage', () => {
		const result = parseResponse({
			Status: 3,
			Authority: [{ name: 'com.', type: 6, TTL: 900, data: 'a.gtld-servers.net. …' }],
			Comment: ['one', 'two'],
		});
		expect(result.status).toBe('NXDOMAIN');
		expect(result.ok).toBe(false);
		expect(result.answers).toEqual([]);
		expect(result.authority[0]?.type).toBe('SOA');
		expect(result.comment).toBe('one two');
		expect(() => parseResponse('<html>')).toThrow(/not a DNS JSON answer/);
		expect(() => parseResponse({ error: 'nope' })).toThrow(/not a DNS JSON answer/);
	});

	it('builds reverse names for PTR lookups', () => {
		expect(reverseName('8.8.4.4')).toBe('4.4.8.8.in-addr.arpa');
		expect(reverseName('2001:db8::1')).toBe(
			'1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
		);
		expect(reverseName('example.com')).toBeNull();
		expect(reverseName('999.1.1.1')).toBeNull();
		expect(queryName('1.1.1.1', 'PTR')).toBe('1.1.1.1.in-addr.arpa');
		expect(queryName('1.1.1.1.in-addr.arpa.', 'PTR')).toBe('1.1.1.1.in-addr.arpa');
		expect(queryName('Example.com', 'A')).toBe('example.com');
	});

	it('formats TTLs', () => {
		expect(formatTtl(0)).toBe('0s');
		expect(formatTtl(90)).toBe('1m 30s');
		expect(formatTtl(3600)).toBe('1h');
		expect(formatTtl(90061)).toBe('1d 1h');
	});
});
