import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Base64',
	description: 'Encode and decode Base64 with full Unicode and URL-safe support.',
	icon: 'binary',
	category: 'encoding',
	keywords: ['b64', 'base64url', 'atob', 'btoa'],
});
