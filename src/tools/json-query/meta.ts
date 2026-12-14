import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JSON Query (JSONPath)',
	description:
		'Run standard JSONPath queries (RFC 9535) on JSON: filters, functions and the path of every match.',
	icon: 'search-code',
	category: 'data',
	keywords: [
		'jsonpath',
		'json path',
		'json query',
		'rfc 9535',
		'filter',
		'select',
		'extract',
		'jq',
		'normalized path',
	],
});
