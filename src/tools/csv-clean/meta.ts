import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'CSV Cleaner',
	description:
		'Remove duplicate rows, fix encodings and garbled letters, split columns and check a CSV file against a schema, without uploading it.',
	icon: 'brush-cleaning',
	category: 'data',
	accepts: ['.csv', '.tsv', '.tab', 'text/csv', 'text/tab-separated-values'],
	keywords: [
		'csv',
		'tsv',
		'clean',
		'duplicates',
		'dedupe',
		'remove duplicates',
		'encoding',
		'utf-8',
		'windows-1252',
		'mojibake',
		'garbled',
		'split column',
		'schema',
		'validate',
		'table schema',
		'frictionless',
		'spreadsheet',
		'excel',
		'delimiter',
	],
});
