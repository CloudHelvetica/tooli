import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'CSV ⇄ JSON',
	description: 'Convert CSV to JSON and JSON to CSV, with quoted fields and custom delimiters.',
	icon: 'table',
	category: 'data',
	keywords: [
		'csv',
		'tsv',
		'json',
		'convert',
		'csv to json',
		'json to csv',
		'spreadsheet',
		'excel',
		'rfc 4180',
	],
});
