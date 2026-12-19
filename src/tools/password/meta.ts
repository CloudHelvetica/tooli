import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Password Generator',
	description: 'Generate strong random passwords with a cryptographically secure, unbiased random source.',
	icon: 'key-round',
	category: 'productivity',
	also: ['security'],
	keywords: ['password', 'passphrase', 'random', 'secure', 'entropy', 'strength', 'secret'],
});
