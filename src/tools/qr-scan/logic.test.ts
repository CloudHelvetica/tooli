import { describe, expect, it } from 'vitest';
import { describeCode, formatName, parseSemicolonFields } from './logic';

describe('parseSemicolonFields', () => {
	it('reads keys and values with escapes', () => {
		const map = parseSemicolonFields('S:My\\;Net;P:pa\\:ss;T:WPA;;');
		expect(map.get('S')).toBe('My;Net');
		expect(map.get('P')).toBe('pa:ss');
		expect(map.get('T')).toBe('WPA');
	});
	it('keeps a final field without a trailing semicolon', () => {
		expect(parseSemicolonFields('S:Home').get('S')).toBe('Home');
	});
});

describe('describeCode', () => {
	it('reads Wi-Fi logins', () => {
		const code = describeCode('WIFI:T:WPA;S:Cafe Guest;P:latte123;H:true;;');
		expect(code.kind).toBe('wifi');
		expect(code.fields).toEqual([
			{ label: 'Network', value: 'Cafe Guest' },
			{ label: 'Password', value: 'latte123' },
			{ label: 'Security', value: 'WPA' },
			{ label: 'Hidden', value: 'Yes' },
		]);
	});
	it('marks open Wi-Fi networks', () => {
		expect(describeCode('WIFI:S:Free;T:nopass;;').fields.at(-1)?.value).toBe('None (open network)');
	});

	it('reads links and warns about risky ones', () => {
		const safe = describeCode('https://example.com/menu');
		expect(safe.kind).toBe('url');
		expect(safe.href).toBe('https://example.com/menu');
		expect(safe.warnings).toEqual([]);
		expect(describeCode('http://example.com').warnings[0]).toMatch(/encrypted/);
		expect(describeCode('https://bit.ly/abc').warnings[0]).toMatch(/shortened/);
		expect(describeCode('https://192.168.0.1/login').warnings[0]).toMatch(/IP address/);
		expect(describeCode('https://xn--pple-43d.com').warnings[0]).toMatch(/look-alike/);
		expect(describeCode('https://paypal.com@evil.example').warnings.some((w) => /user name/.test(w))).toBe(
			true,
		);
	});

	it('treats text with spaces as text, not a link', () => {
		expect(describeCode('https://a.com is great').kind).toBe('text');
		expect(describeCode('hello').kind).toBe('text');
	});

	it('reads vCards', () => {
		const code = describeCode(
			'BEGIN:VCARD\nVERSION:3.0\nN:Doe;Jane;;;\nFN:Jane Doe\nORG:Acme\nTEL;TYPE=CELL:+44 20 7946 0958\nEMAIL:jane@example.com\nADR:;;1 High St;London;;N1 1AA;UK\nEND:VCARD',
		);
		expect(code.kind).toBe('contact');
		expect(code.fields).toContainEqual({ label: 'Name', value: 'Jane Doe' });
		expect(code.fields).toContainEqual({ label: 'Phone', value: '+44 20 7946 0958' });
		expect(code.fields).toContainEqual({ label: 'Address', value: '1 High St, London, N1 1AA, UK' });
	});

	it('reads MECARDs', () => {
		const code = describeCode('MECARD:N:Doe,Jane;TEL:0123;EMAIL:j@x.com;;');
		expect(code.fields).toEqual([
			{ label: 'Name', value: 'Jane Doe' },
			{ label: 'Phone', value: '0123' },
			{ label: 'Email', value: 'j@x.com' },
		]);
	});

	it('reads email, phone, SMS and locations', () => {
		const email = describeCode('mailto:a@b.com?subject=Hi&body=Hello%20there');
		expect(email.fields).toEqual([
			{ label: 'To', value: 'a@b.com' },
			{ label: 'Subject', value: 'Hi' },
			{ label: 'Message', value: 'Hello there' },
		]);
		expect(describeCode('MATMSG:TO:a@b.com;SUB:Hi;BODY:Yo;;').fields[1]).toEqual({
			label: 'Subject',
			value: 'Hi',
		});
		expect(describeCode('tel:+15551234').fields[0].value).toBe('+15551234');
		expect(describeCode('SMSTO:+15551234:Hello').fields).toEqual([
			{ label: 'To', value: '+15551234' },
			{ label: 'Message', value: 'Hello' },
		]);
		expect(describeCode('geo:47.37,8.54').kind).toBe('location');
	});

	it('flags 2FA secrets', () => {
		const code = describeCode('otpauth://totp/Acme:jane?secret=JBSWY3DPEHPK3PXP&issuer=Acme');
		expect(code.kind).toBe('otp');
		expect(code.fields).toContainEqual({ label: 'Issuer', value: 'Acme' });
		expect(code.warnings).toHaveLength(1);
	});
});

describe('formatName', () => {
	it('names known formats and passes others through', () => {
		expect(formatName('ean_13')).toBe('EAN-13');
		expect(formatName('qr_code')).toBe('QR code');
		expect(formatName('new_one')).toBe('new_one');
	});
});
