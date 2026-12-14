import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Excel ⇄ CSV & JSON',
	description:
		'Convert Excel workbooks (.xlsx) to CSV or JSON, sheet by sheet, and turn CSV or JSON into a real Excel file.',
	icon: 'sheet',
	category: 'data',
	accepts: [
		'.xlsx',
		'.xlsm',
		'.csv',
		'.json',
		'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		'application/vnd.ms-excel.sheet.macroenabled.12',
		'text/csv',
		'application/json',
	],
	keywords: [
		'excel',
		'xlsx',
		'xlsm',
		'spreadsheet',
		'workbook',
		'sheet',
		'csv',
		'json',
		'excel to csv',
		'excel to json',
		'csv to excel',
		'json to excel',
		'xlsx to csv',
		'convert',
		'export',
		'libreoffice',
		'google sheets',
	],
	credits: [{ name: 'fast-xml-parser', url: 'https://github.com/NaturalIntelligence/fast-xml-parser' }],
});
