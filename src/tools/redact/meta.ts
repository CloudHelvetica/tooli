import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'AI Prompt Redactor',
	description:
		'Swap API keys, passwords, emails, phone numbers and other private details for placeholders before you paste into an AI chat, then put them back into the reply.',
	icon: 'venetian-mask',
	category: 'security',
	also: ['documents'],
	keywords: [
		'redact',
		'anonymize',
		'anonymise',
		'sanitize',
		'mask',
		'pii',
		'gdpr',
		'chatgpt',
		'claude',
		'llm',
		'prompt',
		'privacy',
		'secrets',
		'api key',
		'placeholder',
		'restore',
	],
});
