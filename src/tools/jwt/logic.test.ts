import { describe, expect, it } from 'vitest';
import { decodeJwt, relativeTime, SAMPLE_JWT, summarizeJwt } from './logic';

/** Build an unsigned-looking token from plain objects (UTF-8 safe). */
function makeToken(header: unknown, payload: unknown, signature = 'c2ln'): string {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
	return `${encode(header)}.${encode(payload)}.${signature}`;
}

describe('jwt', () => {
	it('decodes the sample token, including non-ASCII claims', () => {
		const jwt = decodeJwt(SAMPLE_JWT);
		expect(jwt.header).toEqual({ alg: 'HS256', typ: 'JWT' });
		expect(jwt.payload).toEqual({
			sub: '1234567890',
			name: 'Zoë Example ✨',
			admin: true,
			iat: 1516239022,
			nbf: 1516239022,
			exp: 4102444800,
		});
		expect(jwt.signature).toBe('0LapryKtgVCuvnul0TjBACxCFbjz0DnNRJdMrnQP-oc');
	});

	it('ignores a Bearer prefix, whitespace and line breaks', () => {
		const wrapped = `  Bearer ${SAMPLE_JWT.slice(0, 40)}\n${SAMPLE_JWT.slice(40)}\n`;
		expect(decodeJwt(wrapped)).toEqual(decodeJwt(SAMPLE_JWT));
	});

	it('accepts an empty signature (alg none)', () => {
		const jwt = decodeJwt(makeToken({ alg: 'none' }, { sub: 'a' }, ''));
		expect(jwt.signature).toBe('');
		expect(summarizeJwt(jwt, 0).algorithm).toBe('none');
	});

	it('rejects malformed tokens with clear messages', () => {
		expect(() => decodeJwt('   ')).toThrow(/Paste a token/);
		expect(() => decodeJwt('abc.def')).toThrow(/3 dot-separated parts.*found 2/);
		expect(() => decodeJwt('a.b.c.d.e')).toThrow(/encrypted token/);
		expect(() => decodeJwt('e30.***.sig')).toThrow(/payload is not valid base64url/);
		expect(() => decodeJwt('bm90IGpzb24.e30.sig')).toThrow(/header does not contain valid JSON/);
		expect(() => decodeJwt('e30.WzFd.sig')).toThrow(/payload must be a JSON object/);
		expect(() => decodeJwt('e30._w.sig')).toThrow(/payload does not decode to valid UTF-8/);
	});

	it('reports valid, expired and not-yet-valid by the time claims', () => {
		const now = 1_700_000_000;
		const summary = (payload: Record<string, unknown>) =>
			summarizeJwt(decodeJwt(makeToken({ alg: 'RS256' }, payload)), now);

		expect(summary({ iat: now - 60, exp: now + 7200 })).toMatchObject({
			algorithm: 'RS256',
			issuedAt: now - 60,
			expires: now + 7200,
			status: 'valid',
			statusText: 'Valid — expires in 2 hours',
		});
		expect(summary({ exp: now - 86_400 * 3 })).toMatchObject({
			status: 'expired',
			statusText: 'Expired 3 days ago',
		});
		expect(summary({ exp: now })).toMatchObject({ status: 'expired' });
		expect(summary({ nbf: now + 90, exp: now + 7200 })).toMatchObject({
			status: 'not-yet-valid',
			statusText: 'Not yet valid — starts in 1 minute',
		});
		expect(summary({})).toMatchObject({
			status: 'valid',
			statusText: 'Valid — no expiry set',
			expires: undefined,
		});
	});

	it('ignores non-numeric time claims and a missing algorithm', () => {
		const summary = summarizeJwt(decodeJwt(makeToken({}, { exp: 'tomorrow', iat: null })), 0);
		expect(summary).toMatchObject({
			algorithm: '(missing)',
			expires: undefined,
			issuedAt: undefined,
			status: 'valid',
		});
	});

	it('formats relative times', () => {
		expect(relativeTime(100, 100)).toBe('just now');
		expect(relativeTime(101, 100)).toBe('in 1 second');
		expect(relativeTime(0, 3600 * 5)).toBe('5 hours ago');
		expect(relativeTime(86_400 * 800, 0)).toBe('in 2 years');
	});
});
