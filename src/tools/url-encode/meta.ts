import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'URL Encoder',
	description: 'Percent-encode and decode URLs, and break a URL into its parts and query parameters.',
	icon: 'link',
	category: 'encoding',
	keywords: ['percent', 'urlencode', 'urldecode', 'encodeURIComponent', 'query string', 'uri', 'escape'],
});
