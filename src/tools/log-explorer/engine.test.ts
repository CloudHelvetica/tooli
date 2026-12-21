import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LogIndex, openLog, type Query } from './engine';
import { LEVEL } from './logic';

const ALL: Query = { text: '', regex: false, matchCase: false, exclude: false, levels: Array(5).fill(true) };
const NOW = Date.UTC(2026, 11, 21);
const build = (text: string | Uint8Array) => LogIndex.build(new Blob([text as Uint8Array<ArrayBuffer>]), NOW);

const LOG = [
	'2026-12-21T10:00:00Z INFO start',
	'2026-12-21T10:00:01Z ERROR Job 17 failed',
	'java.lang.IllegalStateException: closed',
	'\tat a.B.c(B.java:1)',
	'',
	'2026-12-21T10:00:02Z ERROR Job 18 failed',
	'java.lang.IllegalStateException: closed',
	'2026-12-21T10:00:03Z WARN Zoë is late',
	'2026-12-21T10:00:04Z ERROR Job 19 failed',
	'2026-12-21T10:00:05Z INFO stop',
].join('\r\n');

describe('LogIndex', () => {
	it('splits a log into entries, with stack traces attached', async () => {
		const { index, summary } = await build(LOG);
		expect(summary).toMatchObject({ lines: 10, entries: 6, format: 'iso', levels: [0, 0, 2, 1, 3] });
		expect(new Date(summary.to).toISOString()).toBe('2026-12-21T10:00:05.000Z');
		await index.query(ALL);
		const rows = await index.rows(0, 10);
		expect(rows.map((r) => [r.line, r.level, r.more])).toEqual([
			[1, LEVEL.info, 0],
			[2, LEVEL.error, 2],
			[6, LEVEL.error, 1],
			[8, LEVEL.warning, 0],
			[9, LEVEL.error, 0],
			[10, LEVEL.info, 0],
		]);
		expect(rows[3]!.text).toBe('2026-12-21T10:00:03Z WARN Zoë is late');
		expect((await index.entry(1)).text).toContain('at a.B.c');
		expect(await index.rows(4, 1)).toHaveLength(1);
	});

	it('groups repeated errors by message and exception, errors first', async () => {
		const { index } = await build(LOG);
		const { groups } = (await index.query(ALL))!;
		expect(groups.map((g) => [g.text, g.count])).toEqual([
			['Job <n> failed (java.lang.IllegalStateException)', 2],
			['Job <n> failed', 1],
			['Zoë is late', 1],
		]);
		expect(groups[0]!.last - groups[0]!.first).toBe(1000);
		expect(groups[0]!.spark.reduce((a, b) => a + b)).toBe(2);
		expect((await index.query({ ...ALL, group: groups[0]!.id }))!.matches).toBe(2);
	});

	it('filters by text, level and time together', async () => {
		const { index } = await build(LOG);
		const matches = async (query: Partial<Query>) => (await index.query({ ...ALL, ...query }))!.matches;
		expect(await matches({ text: 'zoë' })).toBe(1);
		expect(await matches({ text: 'illegalstate' })).toBe(2);
		expect(await matches({ text: 'job 1[78]', regex: true })).toBe(2);
		expect(await matches({ text: 'job', exclude: true })).toBe(3);
		expect(await matches({ levels: [true, true, true, true, false] })).toBe(3);
		const from = Date.UTC(2026, 11, 21, 10, 0, 2);
		expect(await matches({ from, to: from + 1000 })).toBe(2);
		expect(await matches({ text: 'nothing like this' })).toBe(0);
		const { levels } = (await index.query({ ...ALL, text: 'failed', levels: Array(5).fill(false) }))!;
		expect(levels).toEqual([0, 0, 0, 0, 3]);
		expect(await index.query({ ...ALL, text: 'x' }, () => false)).toBeNull();
	});

	it('exports what was found, byte for byte', async () => {
		const { index } = await build(LOG);
		await index.query({ ...ALL, levels: [true, true, true, true, false] });
		expect(await (await index.export()).text()).toBe(
			'2026-12-21T10:00:00Z INFO start\r\n2026-12-21T10:00:03Z WARN Zoë is late\r\n2026-12-21T10:00:05Z INFO stop\n',
		);
	});

	it('reads logs without times line by line', async () => {
		const { summary, index } = await build('one\ntwo\n  wrapped\n\nerror: three\n');
		expect(summary).toMatchObject({ entries: 3, format: null });
		expect((await index.query(ALL))!.buckets).toEqual([]);
		expect((await build('')).summary.entries).toBe(0);
	});

	it('gets entries right across chunk limits', async () => {
		const lines = Array.from(
			{ length: 90_000 },
			(_, i) => `2026-12-21T10:00:00Z INFO number ${i} é ${'x'.repeat(60)}`,
		);
		const text = lines.join('\n');
		expect(Buffer.byteLength(text)).toBeGreaterThan(8 * 1024 * 1024);
		const { index, summary } = await build(text);
		expect(summary.entries).toBe(lines.length);
		expect((await index.query({ ...ALL, text: 'number 4567\\d é', regex: true }))!.matches).toBe(10);
		expect((await index.rows(0, 1))[0]!.text).toBe(lines[45_670]);
	});

	it('finds the spike in the sample', async () => {
		const { index } = await build(readFileSync('public/samples/sample-app.log'));
		const result = (await index.query(ALL))!;
		expect(result.spikesIn).toBe('errors');
		expect(result.spikes).toHaveLength(1);
		const at = new Date(result.buckets[result.spikes[0]!.first]!.start).toISOString();
		expect(at).toBe('2026-12-18T11:40:00.000Z');
		expect(result.groups[0]!.text).toContain('PoolTimeoutException');
	});
});

describe('openLog', () => {
	it('unpacks gzip and converts UTF-16', async () => {
		const open = async (bytes: Uint8Array) =>
			(await openLog(new Blob([bytes as Uint8Array<ArrayBuffer>]))).text();
		expect(await open(gzipSync('hello'))).toBe('hello');
		expect(await open(Buffer.from('\ufeffZoë\n', 'utf16le'))).toBe('Zoë\n');
		await expect(open(gzipSync('hello'.repeat(100)).subarray(0, 20))).rejects.toThrow(/damaged/);
	});
});
