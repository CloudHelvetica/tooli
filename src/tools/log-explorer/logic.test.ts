import { describe, expect, it } from 'vitest';
import {
	bucketScale,
	detectTimeFormat,
	exceptionName,
	findSpikes,
	isContinuation,
	LEVEL,
	LEVELS,
	lineLevel,
	lineTime,
	MAX_BUCKETS,
	template,
	textMatcher,
} from './logic';

const MODIFIED = Date.UTC(2026, 11, 21, 12);
const APACHE =
	'203.0.113.9 - ada [21/Dec/2026:22:11:10 +0100] "GET /cart/77?x=1 HTTP/1.1" 503 512 "-" "Mozilla/5.0"';

describe('lineLevel', () => {
	it.each([
		['2026-12-21 10:00:00 ERROR Something broke', 'error'],
		['2026-12-21 10:00:00,123 [main] WARN  c.e.App - Slow', 'warning'],
		['2026/12/21 10:00:00 [error] 123#0: *1 open() failed', 'error'],
		['[Mon Dec 21 10:00:00.1 2026] [core:warn] [pid 1] hi', 'warning'],
		['{"level":"info","msg":"an error page was served"}', 'info'],
		['{"level":50,"time":1766355070123,"msg":"boom"}', 'error'],
		['time=2026-12-21T10:00:00Z level=warning msg="disk is filling up"', 'warning'],
		['E1221 22:11:10.123456   1 server.go:12] failed', 'error'],
		['I1221 22:11:10.123456   1 server.go:12] started', 'info'],
		['npm ERR! code', 'error'],
		['error: could not compile', 'error'],
		[APACHE, 'error'],
		[APACHE.replace('503', '404'), 'warning'],
		[APACHE.replace('503', '200'), 'info'],
		['java.lang.IllegalStateException: closed', 'error'],
		['The user fixed no errors today', 'other'],
		['DEBUG cache hit', 'debug'],
	])('%s → %s', (line, level) => {
		expect(LEVELS[lineLevel(line)]).toBe(level);
	});
});

describe('lineTime', () => {
	const at = (line: string, modified = MODIFIED) => {
		const format = detectTimeFormat([line], modified);
		return format ? new Date(lineTime(line, format, modified)).toISOString() : null;
	};

	it('reads the usual formats', () => {
		expect(at('2026-12-21T10:00:00.250Z x')).toBe('2026-12-21T10:00:00.250Z');
		expect(at('2026-12-21 10:00:00,5 x')).toBe('2026-12-21T10:00:00.500Z');
		expect(at('2026-12-21T10:00:00+02:00 x')).toBe('2026-12-21T08:00:00.000Z');
		expect(at('2026/12/21 10:00:00 [error] x')).toBe('2026-12-21T10:00:00.000Z');
		expect(at(APACHE)).toBe('2026-12-21T21:11:10.000Z');
		expect(at('21-Dec-2026 10:00:00.007 INFO x')).toBe('2026-12-21T10:00:00.007Z');
		expect(at('Dec  3 10:00:00 host sshd[1]: x')).toBe('2026-12-03T10:00:00.000Z');
		expect(at('[Mon Dec 21 10:00:00.123 2025] [core] x')).toBe('2025-12-21T10:00:00.123Z');
		expect(at('E1221 10:00:00.123456 1 a.go:1] x')).toBe('2026-12-21T10:00:00.123Z');
		expect(at('1766355070 x')).toBe('2025-12-21T22:11:10.000Z');
		expect(at('{"level":30,"time":1766355070123,"msg":"x"}')).toBe('2025-12-21T22:11:10.123Z');
		expect(at('{"ts":1766355070.5,"msg":"x"}')).toBe('2025-12-21T22:11:10.500Z');
		expect(at('no time here 12345')).toBeNull();
	});

	it('puts December lines of a file from January in the year before', () => {
		expect(at('Dec 31 23:59:59 host x', Date.UTC(2027, 0, 2))).toBe('2026-12-31T23:59:59.000Z');
	});
});

describe('template', () => {
	const same = (a: string, b: string) => expect(template(a, 'iso')).toBe(template(b, 'iso'));

	it('gives repeats of a message the same text', () => {
		same(
			'2026-12-21T10:00:00Z ERROR Payment 123 failed for ada@example.com in 3.5s',
			'2026-12-22T11:30:09Z ERROR Payment 98765 failed for bob@example.org in 12s',
		);
		same(
			'2026-12-21T10:00:00Z ERROR job 0b6f3a0e-7a3c-4f0e-9c1d-2f1f0b7f9a11 at 0xDEADBEEF from 10.0.0.1:80',
			'2026-12-21T10:00:01Z ERROR job 1c6f3a0e-7a3c-4f0e-9c1d-2f1f0b7f9a22 at 0x1 from 10.0.0.22:8080',
		);
		same('ERROR no file "a b.txt" on /x?id=1', 'ERROR no file "c.txt" on /x?id=2');
	});

	it('stays readable', () => {
		expect(template('2026-12-21T10:00:00Z ERROR [mail] Could not reach 10.0.0.1 after 3 tries', 'iso')).toBe(
			'[mail] Could not reach <ip> after <n> tries',
		);
		expect(template('{"level":50,"time":1,"msg":"User 5 isn\'t \\"ok\\""}', null)).toBe(
			'User <n> isn\'t "…"',
		);
		expect(template('level=error msg="disk 3 full" host=a', null)).toBe('disk <n> full');
		expect(template(APACHE, 'dayMonth')).toBe('GET /cart/<n> → HTTP 503');
		expect(template('ERROR 2', null)).toBe('<n>');
		expect(template('ERROR', null)).toBe('ERROR');
	});

	it('names exceptions and knows continuation lines', () => {
		expect(exceptionName('java.io.IOException: closed')).toBe('java.io.IOException');
		expect(exceptionName('ValueError: bad')).toBe('ValueError');
		expect(exceptionName('\tat java.io.Reader.read(Reader.java:1)')).toBeNull();
		expect(isContinuation('\tat a.b(C.java:1)')).toBe(true);
		expect(isContinuation('Caused by: x')).toBe(true);
		expect(isContinuation('hello')).toBe(false);
	});
});

describe('bucketScale', () => {
	it('uses round steps and never too many', () => {
		const start = Date.UTC(2026, 11, 21, 10, 3);
		for (const length of [0, 5, 999, 60_000, 3_600_000, 86_400_000, 40 * 86_400_000, 9e11]) {
			const { start: first, step, count } = bucketScale(start, start + length);
			expect(count).toBeLessThanOrEqual(MAX_BUCKETS);
			expect(first).toBeLessThanOrEqual(start);
			expect(first + count * step).toBeGreaterThan(start + length);
		}
		expect(bucketScale(start, start + 3_600_000).step).toBe(60_000);
	});
});

describe('findSpikes', () => {
	it('finds bursts and joins neighbours', () => {
		expect(findSpikes([1, 0, 2, 1, 30, 45, 1, 0, 1, 12, 1, 2])).toEqual([
			{ first: 4, last: 5, peak: 45, usual: 1 },
			{ first: 9, last: 9, peak: 12, usual: 1 },
		]);
	});

	it('leaves steady, noisy or tiny logs alone', () => {
		expect(findSpikes([10, 12, 9, 11, 10, 13, 8, 14])).toEqual([]);
		expect(findSpikes([0, 0, 0, 2, 0, 0, 1])).toEqual([]);
		expect(findSpikes([1, 50])).toEqual([]);
	});
});

describe('textMatcher', () => {
	const filter = { text: 'a.b', regex: false, matchCase: false, exclude: false };

	it('matches text, patterns and their opposite', () => {
		expect(textMatcher({ ...filter, text: '' })).toBeNull();
		expect(textMatcher(filter)!('xA.Bx')).toBe(true);
		expect(textMatcher(filter)!('axb')).toBe(false);
		expect(textMatcher({ ...filter, regex: true })!('axb')).toBe(true);
		expect(textMatcher({ ...filter, matchCase: true })!('A.B')).toBe(false);
		expect(textMatcher({ ...filter, exclude: true })!('A.B')).toBe(false);
		expect(() => textMatcher({ ...filter, text: '(', regex: true })).toThrow(/Invalid pattern/);
		expect(LEVEL.error).toBe(LEVELS.length - 1);
	});
});
