import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'String Escaper',
	description:
		'Escape and unescape text for JSON, JavaScript, HTML, XML, CSV, SQL string literals and regular expressions.',
	icon: 'quote',
	category: 'encoding',
	keywords: [
		'escape',
		'unescape',
		'backslash',
		'string literal',
		'json string',
		'sql quote',
		'regex escape',
		'csv',
	],
});
