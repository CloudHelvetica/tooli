import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'URL Parser & Builder',
	description:
		'Break a URL into scheme, credentials, host, port, path segments and query parameters, then edit the parameters and rebuild it.',
	icon: 'link-2',
	category: 'web',
	keywords: [
		'url',
		'uri',
		'query string',
		'query parameters',
		'search params',
		'parse url',
		'build url',
		'origin',
	],
});
