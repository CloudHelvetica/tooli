import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Regex Tester & Explainer',
	description:
		'Test JavaScript regular expressions live with highlighted matches and replacement, and read what the pattern does in plain English, piece by piece.',
	icon: 'regex',
	category: 'data',
	also: ['documents'],
	keywords: [
		'regexp',
		'regular expression',
		'pattern',
		'match',
		'capture group',
		'replace',
		'test',
		'explain',
		'regex lab',
	],
});
