import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bytesSource, readZip, extract } from '~/lib/unzip';
import { createZip } from '~/lib/zip';
import {
	buildXlsx,
	cellJson,
	columnName,
	decodeXml,
	detectValue,
	headerKeys,
	openWorkbook,
	parseInput,
	parseIsoDate,
	parseRange,
	parseRef,
	sheetNames,
	sheetTable,
	sniffFormat,
	tableToCsv,
	tableToJson,
	unescapeOoxml,
	type WriteSheet,
} from './logic';
import { SAMPLE_CSV, SAMPLE_JSON } from './samples';

/*
 * fixtures/openpyxl.xlsx and openpyxl-1904.xlsx were written by openpyxl 3.1 (formulas without
 * cached results, a rich-text cell, dates, a hidden sheet); libreoffice.xlsx is the first one
 * opened and saved again by LibreOffice 24, which calculated the formulas.
 */
const fixture = (name: string) =>
	new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

async function csvOf(bytes: Uint8Array, sheet = 0, options: Parameters<typeof tableToCsv>[1] = {}) {
	const book = await openWorkbook(bytes);
	return tableToCsv(sheetTable(await book.readSheet(sheet), options), options);
}

const enc = new TextEncoder();
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A hand-written workbook: prefixed elements, every cell type and escapes Excel and others use. */
function handmade(): Uint8Array {
	const files: Record<string, string> = {
		'_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${REL}/officeDocument" Target="/xl/workbook.xml"/></Relationships>`,
		'xl/workbook.xml': `<x:workbook xmlns:x="${NS}" xmlns:r="${REL}"><x:workbookPr date1904="1"/><x:sheets><x:sheet name="Data &amp; more" sheetId="1" r:id="rA"/><x:sheet name="Chart" sheetId="2" r:id="rB"/></x:sheets></x:workbook>`,
		'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rA" Type="${REL}/worksheet" Target="sheets/data.xml"/><Relationship Id="rB" Type="${REL}/chartsheet" Target="chartsheets/sheet1.xml"/><Relationship Id="rS" Type="${REL}/sharedStrings" Target="strings.xml"/><Relationship Id="rT" Type="${REL}/styles" Target="/xl/styles.xml"/></Relationships>`,
		'xl/strings.xml': `<x:sst xmlns:x="${NS}"><x:si><x:t xml:space="preserve">  two&#10;lines_x000D_ </x:t></x:si><x:si><x:r><x:t>Rich </x:t></x:r><x:r><x:rPr><x:b/></x:rPr><x:t>text</x:t></x:r><x:rPh sb="0" eb="1"><x:t>ignored</x:t></x:rPh></x:si><x:si><x:t>&amp;#10; &lt;b&gt; _x005F_x0041_</x:t></x:si><x:si><x:t>0042</x:t></x:si></x:sst>`,
		'xl/styles.xml': `<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="200" formatCode="dd/mm/yyyy"/><numFmt numFmtId="201" formatCode="[$€-407]#,##0.00"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="200"/><xf numFmtId="201"/><xf numFmtId="20"/></cellXfs></styleSheet>`,
		'xl/sheets/data.xml': `<x:worksheet xmlns:x="${NS}"><x:sheetData>
			<x:row r="2"><x:c r="B2" t="s"><x:v>0</x:v></x:c><x:c t="s"><x:v>1</x:v></x:c><x:c t="s"><x:v>2</x:v></x:c><x:c t="s" s="0"><x:v>3</x:v></x:c></x:row>
			<x:row><x:c r="B3" t="inlineStr"><x:is><x:t>inline</x:t></x:is></x:c><x:c r="C3" t="str"><x:f>A1&amp;"x"</x:f><x:v>formula text</x:v></x:c><x:c r="D3" t="b"><x:v>1</x:v></x:c><x:c r="E3" t="e"><x:v>#N/A</x:v></x:c></x:row>
			<x:row r="5"><x:c r="B5" s="1"><x:v>43904</x:v></x:c><x:c r="C5" s="2"><x:v>1234.5</x:v></x:c><x:c r="D5" s="3"><x:v>0.75</x:v></x:c><x:c r="E5" t="d"><x:v>2024-03-15T14:30:00</x:v></x:c><x:c r="F5"><x:f>1+1</x:f></x:c><x:c r="G5" s="2"/></x:row>
			<x:row r="7"><x:c r="B7" t="inlineStr"><x:is><x:t>merged</x:t></x:is></x:c></x:row>
		</x:sheetData><x:mergeCells count="1"><x:mergeCell ref="B7:C8"/></x:mergeCells></x:worksheet>`,
	};
	return createZip(Object.entries(files).map(([name, xml]) => ({ name, data: enc.encode(xml) })));
}

describe('addresses', () => {
	it('converts column letters and references', () => {
		expect([0, 25, 26, 701, 702, 16383].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA', 'XFD']);
		expect(parseRef('$C$12')).toEqual({ row: 11, col: 2 });
		expect(parseRef('XFD1048576')).toEqual({ row: 1048575, col: 16383 });
		expect(parseRef('12')).toBeUndefined();
		expect(parseRange('C3:A1')).toEqual({ r1: 0, c1: 0, r2: 2, c2: 2 });
	});

	it('decodes XML entities once, then SpreadsheetML escapes', () => {
		expect(decodeXml('a &amp;#10; &#10;&#x41;&lt;')).toBe('a &#10; \nA<');
		expect(unescapeOoxml('a_x000D_b _x005F_x0041_')).toBe('a\rb _x0041_');
	});
});

describe('reading workbooks', () => {
	it('reads what LibreOffice wrote: shared strings, cached formula results, dates, merged cells', async () => {
		const book = await openWorkbook(fixture('libreoffice.xlsx'));
		expect(book.date1904).toBe(false);
		expect(book.sheets).toEqual([
			{ name: 'People & Dates', state: 'visible', kind: 'worksheet' },
			{ name: 'Numbers', state: 'visible', kind: 'worksheet' },
			{ name: 'Hidden', state: 'hidden', kind: 'worksheet' },
		]);
		const table = sheetTable(await book.readSheet(0));
		expect(table.range).toEqual({ r1: 0, c1: 0, r2: 11, c2: 7 });
		expect(tableToCsv(table).split('\n').slice(0, 4)).toEqual([
			'Name,Born,Updated,Start,Score,Share,Active,Note',
			// 1815 is before Excel's calendar: the number is kept.
			'Ada Lovelace,-30701,2024-03-15 14:30:05,09:15:00,1234.5,0.125,TRUE,"  padded  "',
			'Grace Hopper,1906-12-09,2023-11-02 08:00:00,17:45:30,-42,1,FALSE,"line1',
			'line2"',
		]);
		const csv = tableToCsv(table);
		expect(csv).toContain('\nZip,,,,1234,,,007\n');
		expect(csv).toContain('\nFormulas,2469,#DIV/0!,Ada Lovelace & Grace Hopper,TRUE,2024-02-29,2426.5,\n');
		expect(csv).toContain('\nBold and italic,,,,,,,\n');
		expect(csv).toContain('\nMerged block,,,,Gap after a blank row,,,\n');
		expect(csv.endsWith('\n,,,,,,,Far cell')).toBe(true);

		const shown = tableToCsv(table, { values: 'display' }).split('\n');
		expect(shown[1]).toBe('Ada Lovelace,-30701,2024-03-15 14:30:05,9:15,"1,234.50",12.5%,TRUE,"  padded  "');
		expect(shown[2]).toBe(
			'Grace Hopper,09/12/1906,2 November 2023 8:00 AM,17:45:30,(42.00),100%,FALSE,"line1',
		);
		expect(shown[4]).toBe('Zip,,,,01234,,,007');

		const filled = tableToCsv(sheetTable(await book.readSheet(0), { fillMerged: true })).split('\n');
		expect(filled.slice(-3, -1)).toEqual([
			'Merged block,Merged block,Merged block,,Gap after a blank row,,,',
			'Merged block,Merged block,Merged block,,,,,',
		]);

		const numbers = JSON.parse(tableToJson(sheetTable(await book.readSheet(1))));
		expect(numbers).toHaveLength(30);
		expect(numbers[29]).toEqual({ n: 30, square: 900, label: 'Row 30' });
		expect(await csvOf(fixture('libreoffice.xlsx'), 2)).toBe('secret');
	});

	it('reads what openpyxl wrote: typed JSON, rich text, formulas without results', async () => {
		const book = await openWorkbook(fixture('openpyxl.xlsx'));
		const table = sheetTable(await book.readSheet(0));
		const records = JSON.parse(tableToJson(table));
		expect(records[0]).toEqual({
			Name: 'Ada Lovelace',
			Born: -30701,
			Updated: '2024-03-15T14:30:05',
			Start: '09:15:00',
			Score: 1234.5,
			Share: 0.125,
			Active: true,
			Note: '  padded  ',
		});
		expect(records[1].Note).toBe('line1\nline2');
		expect(records[2]).toMatchObject({ Name: 'Zip', Born: null, Score: 1234, Note: '007' });
		// openpyxl doesn't calculate, so formula cells have no value to export.
		expect(records[4]).toMatchObject({ Name: 'Formulas', Born: null, Updated: null });
		expect(records[6].Name).toBe('Bold and italic');
		const arrays = JSON.parse(tableToJson(table, { shape: 'arrays', values: 'display' }));
		expect(arrays[1]).toEqual([
			'Ada Lovelace',
			'-30701',
			'2024-03-15 14:30:05',
			'9:15',
			'1,234.50',
			'12.5%',
			'TRUE',
			'  padded  ',
		]);
	});

	it('reads the 1904 date system', async () => {
		const book = await openWorkbook(fixture('openpyxl-1904.xlsx'));
		expect(book.date1904).toBe(true);
		expect(await csvOf(fixture('openpyxl-1904.xlsx'))).toBe('When\n2024-03-15\n1904-01-01 12:00:00');
	});

	it('reads prefixed XML, every cell type, escapes, gaps and merges', async () => {
		const book = await openWorkbook(handmade());
		expect(book.sheets.map((s) => [s.name, s.kind])).toEqual([
			['Data & more', 'worksheet'],
			['Chart', 'chartsheet'],
		]);
		expect(book.date1904).toBe(true);
		const sheet = await book.readSheet(0);
		const table = sheetTable(sheet);
		// F5 (a formula with no result) and G5 (formatted but empty) don't count as used.
		expect(table.range).toEqual({ r1: 1, c1: 1, r2: 6, c2: 4 });
		const rows = JSON.parse(tableToJson(table, { shape: 'arrays' }));
		expect(rows).toEqual([
			['  two\nlines\r ', 'Rich text', '&#10; <b> _x0041_', '0042'],
			['inline', 'formula text', true, '#N/A'],
			[null, null, null, null],
			['2024-03-15', 1234.5, '18:00:00', '2024-03-15T14:30:00'],
			[null, null, null, null],
			['merged', null, null, null],
		]);
		const shown = JSON.parse(tableToJson(table, { shape: 'arrays', values: 'display' }));
		expect(shown[3].slice(0, 4)).toEqual(['15/03/2024', '€1,234.50', '18:00', '2024-03-15 14:30:00']);
		expect((await book.readSheet(1)).rows).toEqual([]);
		expect(
			tableToCsv(sheetTable(sheet, { fillMerged: true }))
				.split('\n')
				.slice(-2),
		).toEqual(['merged,merged,,', 'merged,merged,,']);
	});

	it('explains files it cannot read', async () => {
		await expect(openWorkbook(enc.encode('name,value\n1,2'))).rejects.toThrow(/isn't an Excel workbook/);
		const xls = new Uint8Array(512);
		xls.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
		await expect(openWorkbook(xls)).rejects.toThrow(/Excel 97–2003 \(\.xls\) file or a password-protected/);
		const ods = createZip([{ name: 'content.xml', data: enc.encode('<office:document-content/>') }]);
		await expect(openWorkbook(ods)).rejects.toThrow(/OpenDocument spreadsheet/);
		const xlsb = createZip([{ name: 'xl/workbook.bin', data: new Uint8Array(4) }]);
		await expect(openWorkbook(xlsb)).rejects.toThrow(/binary workbook/);
		const broken = createZip([
			{ name: 'xl/workbook.xml', data: enc.encode('<workbook><sheets><sheet name="a"') },
		]);
		await expect(openWorkbook(broken)).rejects.toThrow(/damaged: xl\/workbook\.xml isn't valid XML/);
	});
});

describe('header keys and JSON values', () => {
	it('names blank headers by column and numbers repeats', () => {
		expect(headerKeys(['id', '', 'id', 'id', ' '], 2)).toEqual(['id', 'D', 'id_2', 'id_3', 'G']);
	});

	it('keeps raw numbers at 15 significant digits', () => {
		expect(cellJson({ t: 'n', v: 0.30000000000000004, z: 'General' }, 'raw', false)).toBe(0.3);
		expect(cellJson({ t: 'e', v: '#REF!' }, 'raw', false)).toBe('#REF!');
		expect(cellJson(undefined, 'raw', false)).toBeNull();
	});
});

describe('writing input', () => {
	it('detects numbers, booleans and ISO dates but keeps identifiers as text', () => {
		expect(detectValue('42')).toBe(42);
		expect(detectValue('-3.5e2')).toBe(-350);
		expect(detectValue('0.5')).toBe(0.5);
		expect(detectValue('.5')).toBe(0.5);
		for (const text of ['007', '+44 20 7946 0000', '1234567890123456789', '1,234', '1.2.3', '12%', ' 1'])
			expect(detectValue(text), text).toBe(text);
		expect(detectValue('TRUE')).toBe(true);
		expect(detectValue('false')).toBe(false);
		expect(detectValue('')).toBeNull();
		expect(detectValue('2024-03-15')).toEqual({ serial: 45366, kind: 'date' });
		expect(detectValue('2024-02-30')).toBe('2024-02-30');
		expect(parseIsoDate('2024-03-15T14:30:00Z')).toEqual({ serial: 45366 + 14.5 / 24, kind: 'datetime' });
		expect(parseIsoDate('2024-03-15 14:30')?.kind).toBe('datetime');
		expect(parseIsoDate('2024-03-15T14:30:00+02:00')).toBeUndefined();
		expect(parseIsoDate('09:05')).toEqual({ serial: (9 * 60 + 5) / 1440, kind: 'time' });
		expect(parseIsoDate('25:00')).toBeUndefined();
		expect(parseIsoDate('1899-12-31')).toBeUndefined();
	});

	it('sniffs JSON and the CSV delimiter', () => {
		expect(sniffFormat(' [1]')).toEqual({ format: 'json', delimiter: ',' });
		expect(sniffFormat('a;b;"c,d"\n1;2;3')).toEqual({ format: 'csv', delimiter: ';' });
		expect(sniffFormat('a\tb\n')).toEqual({ format: 'csv', delimiter: '\t' });
		expect(sniffFormat('single')).toEqual({ format: 'csv', delimiter: ',' });
	});

	it('parses CSV and JSON into sheets', () => {
		const [csv] = parseInput(SAMPLE_CSV, { format: 'csv' });
		expect(csv!.rows[1]).toEqual([
			1001,
			{ serial: 45366, kind: 'date' },
			'Ada Lovelace',
			'Notebook',
			'007',
			3,
			4.5,
			true,
		]);
		expect(csv!.rows[4]![7]).toBeNull();
		// A column of codes stays text, even where a code has no leading zero.
		expect(parseInput('code,n\n007,1\n104,2', { format: 'csv' })[0]!.rows).toEqual([
			['code', 'n'],
			['007', 1],
			['104', 2],
		]);
		const [plain] = parseInput('a,b\n1,TRUE', { format: 'csv', detectTypes: false });
		expect(plain!.rows).toEqual([
			['a', 'b'],
			['1', 'TRUE'],
		]);
		const [objects] = parseInput('[{"a":1,"b":{"x":[1]}},{"c":"2024-03-15","a":null}]', { format: 'json' });
		expect(objects!.rows).toEqual([
			['a', 'b', 'c'],
			[1, '{"x":[1]}', null],
			[null, null, { serial: 45366, kind: 'date' }],
		]);
		const many = parseInput(SAMPLE_JSON, { format: 'json' });
		expect(many.map((s) => [s.name, s.rows.length])).toEqual([
			['Orders', 5],
			['Stock', 4],
		]);
		expect(parseInput('[[1,"x"],[true]]', { format: 'json', header: false })[0]).toEqual({
			name: 'Sheet1',
			rows: [[1, 'x'], [true]],
			header: false,
		});
		expect(parseInput('[1,2]', { format: 'json' })[0]!.rows).toEqual([[1], [2]]);
		expect(parseInput('  ', { format: 'json' })).toEqual([]);
		expect(() => parseInput('{"a":', { format: 'json' })).toThrow(/^Invalid JSON/);
		expect(() => parseInput('42', { format: 'json' })).toThrow(/Expected a JSON array/);
	});

	it('makes valid, unique sheet names', () => {
		expect(sheetNames(['a/b', 'A/B', '', 'History', "'quoted'", 'x'.repeat(40), 'x'.repeat(40)])).toEqual([
			'a_b',
			'A_B (2)',
			'Sheet3',
			'History_',
			'quoted',
			'x'.repeat(31),
			`${'x'.repeat(27)} (2)`,
		]);
	});
});

describe('writing workbooks', () => {
	async function parts(bytes: Uint8Array): Promise<Record<string, string>> {
		const source = bytesSource(bytes);
		const { items } = await readZip(source);
		const out: Record<string, string> = {};
		for (const item of items) out[item.name] = new TextDecoder().decode(await extract(source, item));
		return out;
	}

	it('round-trips typed cells through our own reader', async () => {
		const sheets = parseInput(SAMPLE_CSV, { format: 'csv' });
		const { bytes, warnings } = await buildXlsx(sheets);
		expect(warnings).toEqual([]);
		const book = await openWorkbook(bytes);
		expect(book.sheets).toEqual([{ name: 'Sheet1', state: 'visible', kind: 'worksheet' }]);
		const table = sheetTable(await book.readSheet(0));
		expect(tableToCsv(table)).toBe(SAMPLE_CSV.trim().replace('2024-03-16T09:30:00', '2024-03-16 09:30:00'));
		const json = JSON.parse(tableToJson(table));
		expect(json[0]).toEqual({
			Order: 1001,
			Date: '2024-03-15',
			Customer: 'Ada Lovelace',
			Product: 'Notebook',
			Code: '007',
			Quantity: 3,
			'Unit price': 4.5,
			Paid: true,
		});
	});

	it('writes a bold, frozen header, date formats, column widths and several sheets', async () => {
		const sheets = parseInput(SAMPLE_JSON, { format: 'json' });
		const files = await parts((await buildXlsx(sheets)).bytes);
		expect(Object.keys(files)).toEqual([
			'[Content_Types].xml',
			'_rels/.rels',
			'xl/workbook.xml',
			'xl/_rels/workbook.xml.rels',
			'xl/worksheets/sheet1.xml',
			'xl/worksheets/sheet2.xml',
			'xl/styles.xml',
			'xl/sharedStrings.xml',
		]);
		expect(files['xl/workbook.xml']).toContain(
			'<sheet name="Orders" sheetId="1" r:id="rId1"/><sheet name="Stock"',
		);
		const sheet = files['xl/worksheets/sheet1.xml']!;
		expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
		expect(sheet).toContain('<c r="A1" s="1" t="s">');
		expect(sheet).toContain('<c r="B2" s="2"><v>45366</v></c>');
		expect(sheet).toContain('<c r="B3" s="3"><v>45367.395833333336</v></c>');
		expect(sheet).toContain('<c r="H2" t="b"><v>1</v></c>');
		expect(sheet).toMatch(/<col min="3" max="3" width="19\.7109" customWidth="1"\/>/);
		expect(files['xl/styles.xml']).toContain('formatCode="yyyy-mm-dd hh:mm:ss"');
		const book = await openWorkbook((await buildXlsx(sheets)).bytes);
		expect(book.sheets.map((s) => s.name)).toEqual(['Orders', 'Stock']);
		expect(tableToCsv(sheetTable(await book.readSheet(1)))).toBe(
			'Product,In stock,Checked\nNotebook,120,2024-03-01\n"Pens, blue",900,2024-03-02\nDesk lamp,14,2024-02-28 16:45:00',
		);
	});

	it('escapes text that XML cannot hold as-is', async () => {
		const tricky = [
			'a & b < c > "d"',
			'cr\r\nlf',
			' lead',
			'bell\u0007',
			'_x0041_ stays',
			'emoji 😀',
			'tab\there',
		];
		const { bytes } = await buildXlsx([{ name: 'T', rows: tricky.map((t) => [t]), header: false }]);
		const files = await parts(bytes);
		expect(files['xl/sharedStrings.xml']).toContain('<t xml:space="preserve">cr&#13;\nlf</t>');
		expect(files['xl/sharedStrings.xml']).toContain('<t>bell_x0007_</t>');
		expect(files['xl/sharedStrings.xml']).toContain('<t xml:space="preserve"> lead</t>');
		expect(files['xl/sharedStrings.xml']).toContain('<t>_x005F_x0041_ stays</t>');
		const book = await openWorkbook(bytes);
		const rows = JSON.parse(tableToJson(sheetTable(await book.readSheet(0)), { shape: 'arrays' }));
		expect(rows.map((r: string[]) => r[0])).toEqual(tricky);
	});

	it('cuts text longer than a cell can hold and checks the size limits', async () => {
		const long = 'x'.repeat(40_000);
		const { bytes, warnings } = await buildXlsx([{ name: 'L', rows: [[long, long]], header: false }]);
		expect(warnings).toEqual([
			"2 cells were longer than Excel's limit of 32,767 characters and were cut short.",
		]);
		const book = await openWorkbook(bytes);
		const cells = (await book.readSheet(0)).rows[0]!;
		expect(cells[0]).toEqual({ t: 's', v: 'x'.repeat(32_767), z: 'General' });
		await expect(
			buildXlsx([{ name: 'W', rows: [new Array(16_385).fill(1)], header: false }]),
		).rejects.toThrow(/16,385 columns; Excel's limit is 16,384/);
	});

	it('writes and reads back a large sheet', async () => {
		const rows: WriteSheet['rows'] = [['id', 'name', 'when', 'ok']];
		for (let i = 1; i <= 20_000; i++)
			rows.push([i, `Item ${i}`, { serial: 45000 + i, kind: 'date' }, i % 2 === 0]);
		const { bytes } = await buildXlsx([{ name: 'Big', rows, header: true }]);
		const book = await openWorkbook(bytes);
		const table = sheetTable(await book.readSheet(0));
		expect(table.rows).toHaveLength(20_001);
		const last = JSON.parse(tableToJson(table)).at(-1);
		expect(last).toEqual({ id: 20000, name: 'Item 20000', when: '2077-12-16', ok: true });
	});

	it('writes an empty workbook that still opens', async () => {
		const book = await openWorkbook((await buildXlsx([])).bytes);
		expect(book.sheets.map((s) => s.name)).toEqual(['Sheet1']);
		expect(sheetTable(await book.readSheet(0)).rows).toEqual([]);
	});
});
