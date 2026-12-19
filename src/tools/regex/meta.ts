import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Regex Tester',
	description:
		'Test JavaScript regular expressions live with highlighted matches, capture groups and replacement.',
	icon: 'regex',
	category: 'data',
	also: ['documents'],
	keywords: ['regexp', 'regular expression', 'pattern', 'match', 'capture group', 'replace', 'test'],
});
