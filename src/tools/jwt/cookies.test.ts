import { describe, expect, it } from 'vitest';
import { checkSigned, parseCookies, readValue } from './cookies';
import { SAMPLE_JWT } from './logic';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const parse = (text: string) => parseCookies(text, NOW);
const levels = (text: string) => parse(text)[0]!.issues.map((i) => i.level);
const problems = (text: string) =>
	parse(text)[0]!
		.issues.map((i) => i.text)
		.join(' ');

// Made with itsdangerous 2.2 (Flask's session serializer) and cookie-signature 1.2 (Express).
const FLASK = 'eyJ1c2VyX2lkIjo0Miwicm9sZSI6ImFkbWluIn0.aymlJQ.6F-hQnNKMqqV-v_qwxpDSZ-5nd4';
const FLASK_COMPRESSED = '.eJyrVsosSc0tVrKKVkpU0hnFo3gUY8WxtQAeKadt.aymlJQ.NTk_hpCipk494gshZxaL0Hqig3o';
const EXPRESS = 's%3Ahello-session.OFLQZD17gdf6821S4clHMdqV0UKEp9NpZ0iRMQrHXSY';

describe('parseCookies', () => {
	it('reads request headers', () => {
		expect(parse('Cookie: a=1; b=x=y; c=').map((c) => [c.name, c.value, c.set])).toEqual([
			['a', '1', false],
			['b', 'x=y', false],
			['c', '', false],
		]);
		expect(parse('a=1; b=2')).toHaveLength(2);
	});

	it('reads response headers with attributes, also from curl', () => {
		const [cookie] = parse('< set-cookie: id=abc; path=/; HTTPONLY; secure; samesite=Lax; max-age=3600');
		expect(cookie).toMatchObject({ name: 'id', value: 'abc', set: true, issues: [] });
		expect(cookie!.attributes).toEqual([
			['Path', '/'],
			['HttpOnly', ''],
			['Secure', ''],
			['SameSite', 'Lax'],
			['Max-Age', '3600'],
		]);
		expect(parse('id=abc; Path=/')[0]!.set).toBe(true);
		expect(parse('Set-Cookie: a=1\nSet-Cookie: b=2')).toHaveLength(2);
	});

	it('flags missing protections', () => {
		expect(levels('Set-Cookie: id=1; Max-Age=60')).toEqual(['warning', 'warning', 'info']);
		expect(problems('Set-Cookie: id=1; SameSite=None')).toMatch(/SameSite=None requires Secure/);
		expect(problems('Set-Cookie: __Host-id=1; Secure; Domain=a.com')).toMatch(
			/requires Path=\/ and no Domain attribute/,
		);
		expect(levels('Set-Cookie: __Host-id=1; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=9')).toEqual(
			[],
		);
		expect(problems('Set-Cookie: __Secure-id=1')).toMatch(/__Secure- prefix requires Secure/);
		expect(problems(`Set-Cookie: id=${'x'.repeat(5000)}; Path=/`)).toMatch(/5002 bytes/);
	});

	it('reads lifetimes, with Max-Age before Expires', () => {
		const base = 'Set-Cookie: id=1; Secure; HttpOnly; SameSite=Lax; ';
		expect(problems(`${base}Expires=Thu, 01 Jan 1970 00:00:00 GMT`)).toMatch(/deletes the cookie/);
		expect(problems(`${base}Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60`)).toBe('');
		expect(problems(`${base}Max-Age=63072000`)).toMatch(/730 days; browsers cap that at 400/);
		expect(problems(`${base}Expires=soon`)).toMatch(/not a date/);
		expect(problems(base)).toMatch(/until the browser is closed/);
	});

	it('explains text without cookies', () => {
		expect(parse('')).toEqual([]);
		expect(() => parse('hello')).toThrow(/No cookies found/);
	});
});

describe('readValue', () => {
	it('recognises tokens and JSON', async () => {
		expect(await readValue(SAMPLE_JWT)).toEqual({ kind: 'JSON Web Token', jwt: SAMPLE_JWT });
		expect((await readValue(`Bearer%20${SAMPLE_JWT}`)).jwt).toBe(SAMPLE_JWT);
		expect(await readValue('%7B%22a%22%3A1%7D')).toEqual({ kind: 'JSON', text: '{\n  "a": 1\n}' });
		expect(await readValue(btoa('{"a":1}'))).toMatchObject({ kind: 'JSON in Base64' });
		expect(await readValue('dark')).toEqual({ kind: 'Text' });
		expect(await readValue('a%20b')).toEqual({ kind: 'Text', text: 'a b' });
		expect(await readValue('100%')).toEqual({ kind: 'Text' });
	});

	it('opens Flask sessions and checks their signature', async () => {
		const content = await readValue(FLASK);
		expect(content.kind).toBe('Flask session cookie');
		expect(JSON.parse(content.text!)).toEqual({ user_id: 42, role: 'admin' });
		expect(content.signed!.at!.getUTCFullYear()).toBe(2026);
		expect(await checkSigned(content.signed!, 'flask-secret')).toBe(true);
		expect(await checkSigned(content.signed!, 'other')).toBe(false);
		expect(await checkSigned(content.signed!, '')).toBe(false);
	});

	it('unpacks compressed Flask sessions', async () => {
		const content = await readValue(FLASK_COMPRESSED);
		expect(JSON.parse(content.text!).items).toHaveLength(200);
		expect(await checkSigned(content.signed!, 'flask-secret')).toBe(true);
	});

	it('opens Express signed cookies and checks their signature', async () => {
		const content = await readValue(EXPRESS);
		expect(content).toMatchObject({ kind: 'Express signed cookie', text: 'hello-session' });
		expect(await checkSigned(content.signed!, 'express-secret')).toBe(true);
		expect(await checkSigned({ ...content.signed!, data: 'other' }, 'express-secret')).toBe(false);
	});
});
