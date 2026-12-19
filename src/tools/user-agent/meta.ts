import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'User-Agent Parser',
	description:
		'See which browser, operating system, device and engine a User-Agent string comes from, and spot bots and crawlers.',
	icon: 'monitor-smartphone',
	category: 'web',
	keywords: [
		'user agent',
		'ua',
		'browser detection',
		'user-agent string',
		'bot',
		'crawler',
		'what is my browser',
		'client hints',
	],
});
