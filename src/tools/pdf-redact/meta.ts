import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Redact PDF',
	description:
		'Black out names, numbers and other private details in a PDF for real: the covered text is removed, not just hidden.',
	icon: 'square-pen',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'redact',
		'redaction',
		'black out',
		'blackout',
		'censor',
		'hide text',
		'remove text',
		'anonymize',
		'anonymise',
		'gdpr',
		'foia',
		'sanitize pdf',
	],
	credits: [
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
	],
});
