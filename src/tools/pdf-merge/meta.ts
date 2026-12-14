import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Merge PDF',
	description: 'Combine several PDFs into one, in the order you choose. Your files never leave your device.',
	icon: 'combine',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: ['combine pdf', 'join pdf', 'append pdf', 'concatenate', 'pdf merger'],
	credits: [{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' }],
});
