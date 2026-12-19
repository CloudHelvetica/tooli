import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'cURL to Code',
	description:
		'Turn a curl command, as copied from your browser or API docs, into JavaScript fetch, Python requests or Go code.',
	icon: 'terminal',
	category: 'web',
	keywords: [
		'curl',
		'curl to fetch',
		'curl to python',
		'curl to go',
		'requests',
		'http request',
		'copy as curl',
		'api',
	],
});
