import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'AI PII Redactor',
	description:
		'Find names, addresses, account numbers, phone numbers and other personal data in any text with an AI model that runs in your browser, then redact it.',
	icon: 'scan-eye',
	category: 'security',
	also: ['documents'],
	network:
		'The AI model (about 800 MB) downloads once from Hugging Face and stays in your browser. Your text never leaves this tab.',
	keywords: [
		'pii',
		'personal data',
		'redact',
		'anonymize',
		'anonymise',
		'de-identify',
		'gdpr',
		'names',
		'addresses',
		'account number',
		'ner',
		'privacy filter',
		'ai',
	],
	accepts: ['text/*', '.txt', '.md', '.csv', '.json', '.log', '.eml'],
	credits: [
		{ name: 'OpenAI Privacy Filter (Apache-2.0)', url: 'https://huggingface.co/openai/privacy-filter' },
		{ name: 'Transformers.js', url: 'https://github.com/huggingface/transformers.js' },
		{ name: 'ONNX Runtime', url: 'https://onnxruntime.ai' },
	],
});
