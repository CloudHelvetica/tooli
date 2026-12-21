import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSchema } from './schema';
import { CsvSession, type Settings } from './session';

const settings = (clean: Partial<Settings['clean']> = {}): Settings => ({
	encoding: 'auto',
	delimiter: 'auto',
	repair: true,
	clean: {
		header: true,
		trim: true,
		invisible: true,
		placeholders: true,
		emptyRows: true,
		emptyColumns: true,
		snakeNames: false,
		splits: [],
		dedupe: 'first',
		dedupeColumns: [],
		dedupeIgnoreCase: false,
		...clean,
	},
});

describe('CsvSession', () => {
	const sample = new CsvSession(readFileSync('public/samples/sample-customers.csv'));
	const schema = parseSchema(readFileSync('public/samples/sample-customers.schema.json', 'utf8'));

	it('cleans the sample file', async () => {
		const result = sample.run(settings());
		expect(result).toMatchObject({
			encoding: 'windows-1252',
			delimiter: 'semicolon',
			repaired: true,
			unreadable: 0,
			before: 14,
			after: 12,
			changes: { duplicates: 1, emptyRows: 1, uneven: 0 },
		});
		const names = sample.rows('all', 0, 100).rows.map((row) => row.cells[1]);
		expect(names.slice(1, 4)).toEqual(['Grace Hopper', 'José Álvarez', 'Zoë Müller']);
		const text = await sample.export('comma', { header: true, mark: false }).text();
		expect(text).toMatch(/^Customer ID,Full Name,/);
		expect(text).toContain(`"Says ""call; don't write"""`);
		expect(text.endsWith('\r\n')).toBe(true);
		const marked = await sample.export('tab', { header: false, mark: true }).arrayBuffer();
		expect([...new Uint8Array(marked, 0, 4)]).toEqual([0xef, 0xbb, 0xbf, 0x31]);
	});

	it('checks it against the sample schema', async () => {
		const { check } = sample.run({ ...settings(), schema });
		expect(check).toMatchObject({ total: 7, badRows: 6 });
		expect(sample.rows('bad', 0, 100).rows.map((row) => row.source)).toEqual([7, 9, 10, 11, 13, 14]);
		const unique = check!.problems.find((p) => p.message === 'Must be unique')!;
		expect(sample.rows(unique.id, 0, 100)).toMatchObject({
			total: 1,
			rows: [{ source: 13, issues: { 0: 'Must be unique, but row 12 has it too' } }],
		});
		expect(await sample.exportIssues().text()).toContain('9,Signed Up,2026-02-30,This date does not exist');
	});

	it('reports a schema it cannot use, and still cleans', () => {
		const broken = {
			fields: [{ name: 'a', type: 'string' as const, constraints: { pattern: '(' } }],
			missingValues: [''],
		};
		const result = sample.run({ ...settings(), schema: broken });
		expect(result.schemaError).toMatch(/regular expression/);
		expect(result.after).toBe(12);
		expect(sample.rows('bad', 0, 10).total).toBe(0);
	});

	it('handles empty files', () => {
		const empty = new CsvSession(new Uint8Array());
		expect(empty.run(settings())).toMatchObject({ header: [], before: 0, after: 0 });
	});
});
