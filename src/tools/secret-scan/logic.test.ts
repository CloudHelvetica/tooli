import { describe, expect, it } from 'vitest';
import { describeCounts, looksBinary, scan } from './logic';

const ENV = [
	'# Production settings',
	'NODE_ENV=production',
	'DB_PASSWORD=hunter2!x',
	'DATABASE_URL=postgres://admin:s3cr3tPass@db.internal:5432/app',
	'STRIPE_SECRET_KEY=sk_live_51HxYzAbCdEfGhIjKlMnOpQrSt',
	'SUPPORT_EMAIL=help@example.com',
	'API_KEY=${API_KEY}',
	'SESSION_TTL=3600',
].join('\n');

describe('secret scanner', () => {
	it('lists secrets by severity with line numbers and masked values', () => {
		const result = scan(ENV);
		expect(result.findings.map((f) => [f.severity, f.label, f.line, f.column])).toEqual([
			['critical', 'Stripe live secret key', 5, 19],
			['high', 'Password in DB_PASSWORD', 3, 13],
			['high', 'Username and password in a URL', 4, 25],
		]);
		expect(result.counts).toEqual({ critical: 1, high: 2, medium: 0, low: 0 });
		expect(result.lines).toBe(8);
		expect(describeCounts(result.counts)).toBe('1 critical, 2 high');
	});

	it('never shows a secret in full', () => {
		const result = scan(ENV);
		const shown = result.findings.map((f) => `${f.masked} ${f.excerpt}`).join('\n');
		expect(shown).not.toMatch(/hunter2|s3cr3tPass|HxYzAbCdEf/);
		expect(result.findings[0]!.excerpt).toBe(`STRIPE_SECRET_KEY=sk_l${'•'.repeat(12)}St`);
		expect(result.findings[2]!.excerpt).toBe(
			`DATABASE_URL=postgres://${'•'.repeat(12)}@db.internal:5432/app`,
		);
	});

	it('only reports personal data when asked', () => {
		expect(scan(ENV).findings.some((f) => f.kind === 'email')).toBe(false);
		expect(scan(ENV, { personal: true }).findings.map((f) => f.label)).toContain('Email address');
	});

	it('can leave out random-looking strings', () => {
		const text = 'session_cookie: Xk9mQ2vL8pR4tZ7wN3bY6cF1hJ5sD0gA';
		expect(scan(text).findings.map((f) => f.label)).toEqual(['Random-looking string']);
		expect(scan(text, { entropy: false }).findings).toEqual([]);
	});

	it('marks repeats and masks every secret on a shared line', () => {
		const result = scan(
			'PASSWORD=hunter2!x\nlog: auth failed user=admin pass hunter2!x token=ghp_1234567890abcdefghijklmnopqrstuvwxyzAB',
		);
		const repeat = result.findings.find((f) => f.repeat)!;
		expect(repeat).toMatchObject({ line: 2, label: 'Password in PASSWORD' });
		expect(repeat.excerpt).not.toContain('hunter2');
		expect(repeat.excerpt).not.toContain('ghp_1234');
	});

	it('shortens long lines around the finding', () => {
		const text = `${'a '.repeat(200)}key=sk_live_51HxYzAbCdEfGhIjKlMnOpQrSt ${'b '.repeat(200)}`;
		const [finding] = scan(text).findings;
		expect(finding!.excerpt.length).toBeLessThanOrEqual(142);
		expect(finding!.excerpt).toMatch(/^….*sk_l•+St.*…$/);
	});

	it('reports a clean file as empty', () => {
		expect(scan('just: some\nordinary: config\nport: 8080').findings).toEqual([]);
	});

	it('spots binary files', () => {
		expect(looksBinary(new Uint8Array([0x89, 0x50, 0x00]))).toBe(true);
		expect(looksBinary(new TextEncoder().encode('KEY=value'))).toBe(false);
	});
});
