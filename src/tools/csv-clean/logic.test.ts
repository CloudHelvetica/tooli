import { describe, expect, it } from 'vitest';
import { parseCsv } from '~/tools/csv-json/logic';
import { decodeText, detectEncoding, ENCODINGS, fixMojibake, type Encoding } from './encoding';
import { cleanTable, detectDelimiter, snakeCase, uniqueHeader, type CleanOptions } from './logic';

const OFF: CleanOptions = {
	header: true,
	trim: false,
	invisible: false,
	placeholders: false,
	emptyRows: false,
	emptyColumns: false,
	snakeNames: false,
	splits: [],
	dedupe: 'off',
	dedupeColumns: [],
	dedupeIgnoreCase: false,
};
const clean = (csv: string, options: Partial<CleanOptions> = {}) =>
	cleanTable(parseCsv(csv), { ...OFF, ...options });

describe('encodings', () => {
	it('detects byte order marks, UTF-8, UTF-16 and falls back to Windows-1252', () => {
		expect(detectEncoding(Buffer.from('\ufeffa,é', 'utf16le'))).toBe('utf-16le');
		expect(detectEncoding(Buffer.from('name,city\n', 'utf16le'))).toBe('utf-16le');
		expect(detectEncoding(Buffer.from('name,city\n', 'utf16le').swap16())).toBe('utf-16be');
		expect(detectEncoding(Buffer.from('Zoë'))).toBe('utf-8');
		expect(detectEncoding(Buffer.from('Zoë', 'latin1'))).toBe('windows-1252');
		expect(detectEncoding(new Uint8Array())).toBe('utf-8');
	});

	it('decodes every encoding offered, without the mark', () => {
		for (const label of Object.keys(ENCODINGS) as Encoding[])
			expect(() => decodeText(Buffer.from('ab'), label)).not.toThrow();
		expect(decodeText(Buffer.from('\ufeffa'), 'utf-8')).toBe('a');
		expect(decodeText(Uint8Array.of(0x8e), 'macintosh')).toBe('é');
	});

	it('repairs UTF-8 read as Windows-1252, once or twice over', () => {
		const garble = (text: string) => decodeText(Buffer.from(text), 'windows-1252');
		for (const text of ['Café Zürich', 'it’s “fine” – €5', 'Łódź', '日本', '👋🏽']) {
			expect(fixMojibake(garble(text))).toBe(text);
			expect(fixMojibake(garble(garble(text)))).toBe(text);
			expect(fixMojibake(text)).toBe(text);
		}
		expect(fixMojibake('Ângela, São Paulo, NAÏVE, 5 Å')).toBe('Ângela, São Paulo, NAÏVE, 5 Å');
	});
});

describe('detectDelimiter', () => {
	it('finds the delimiter, ignoring others inside values', () => {
		expect(detectDelimiter('a,b\n1,2')).toBe('comma');
		expect(detectDelimiter('name;price\nx;1,5\ny;2,5')).toBe('semicolon');
		expect(detectDelimiter('a\tb\n1\t2')).toBe('tab');
		expect(detectDelimiter('a|b|c\n1|2|3')).toBe('pipe');
		expect(detectDelimiter('a,b\n"x;y;z",1')).toBe('comma');
		expect(detectDelimiter('just one column')).toBe('comma');
	});
});

describe('cleanTable', () => {
	it('leaves a table alone when every step is off', () => {
		const { header, rows, sources, changes } = clean('a,b\n x ,N/A\n1,2');
		expect(header).toEqual(['a', 'b']);
		expect(rows).toEqual([
			[' x ', 'N/A'],
			['1', '2'],
		]);
		expect(sources).toEqual([2, 3]);
		expect(Object.values(changes).every((n) => n === 0)).toBe(true);
	});

	it('trims, removes invisible characters and empties placeholders', () => {
		const options = { trim: true, invisible: true, placeholders: true };
		const { rows, changes } = clean('a,b,c\n x  y ,\u00a0N/A,z\u200b\n👨‍👩‍👧,ok,NULL', options);
		expect(rows).toEqual([
			['x y', '', 'z'],
			['👨‍👩‍👧', 'ok', ''],
		]);
		expect(changes).toMatchObject({ cells: 2, placeholders: 2 });
	});

	it('keeps answers that only look like placeholders', () => {
		expect(clean('country,allergies\nNA,None', { placeholders: true }).rows).toEqual([['NA', 'None']]);
	});

	it('names columns and pads uneven rows', () => {
		const { header, rows, changes } = clean('First Name,,First Name\n1,2\n1,2,3,4');
		expect(header).toEqual(['First Name', 'column_2', 'First Name_2', 'column_4']);
		expect(rows[0]).toEqual(['1', '2', '', '']);
		expect(changes.uneven).toBe(2);
		expect(clean('a,b', { header: false })).toMatchObject({
			header: ['column_1', 'column_2'],
			rows: [['a', 'b']],
			sources: [1],
		});
	});

	it('drops empty rows and columns', () => {
		const { header, rows, sources, changes } = clean('a,b,c\n1,,3\n,,\n4,,6', {
			emptyRows: true,
			emptyColumns: true,
		});
		expect(header).toEqual(['a', 'c']);
		expect(rows).toEqual([
			['1', '3'],
			['4', '6'],
		]);
		expect(sources).toEqual([2, 4]);
		expect(changes).toMatchObject({ emptyRows: 1, emptyColumns: 1 });
	});

	it('removes duplicates by all or some columns, keeping the first or last', () => {
		const csv = 'mail,n\nA@x,1\na@x,2\nA@x,1\nb@x,3';
		expect(clean(csv, { dedupe: 'first' }).sources).toEqual([2, 3, 5]);
		const byMail = { dedupeColumns: ['mail'], dedupeIgnoreCase: true };
		expect(clean(csv, { dedupe: 'first', ...byMail }).sources).toEqual([2, 5]);
		const last = clean(csv, { dedupe: 'last', ...byMail });
		expect(last.sources).toEqual([4, 5]);
		expect(last.changes.duplicates).toBe(2);
	});

	it('splits columns', () => {
		const csv = 'name,x\nAda King Lovelace,1\nPlato,2';
		const split = (names: string[]) => clean(csv, { splits: [{ column: 'name', separator: ' ', names }] });
		expect(split([])).toMatchObject({
			header: ['name_1', 'name_2', 'name_3', 'x'],
			rows: [
				['Ada', 'King', 'Lovelace', '1'],
				['Plato', '', '', '2'],
			],
			changes: { split: 1 },
		});
		expect(split(['first', 'last'])).toMatchObject({
			header: ['first', 'last', 'x'],
			rows: [
				['Ada', 'King Lovelace', '1'],
				['Plato', '', '2'],
			],
		});
		expect(clean(csv, { splits: [{ column: 'gone', separator: ' ', names: [] }] }).header).toHaveLength(2);
	});

	it('makes tidy names', () => {
		expect(['First Name', 'orderID', 'HTTPStatus', 'Größe (cm)', '%'].map(snakeCase)).toEqual([
			'first_name',
			'order_id',
			'http_status',
			'große_cm',
			'column',
		]);
		expect(uniqueHeader(['a', 'a', 'a_2', ''])).toEqual(['a', 'a_2', 'a_2_2', 'column_4']);
	});
});
