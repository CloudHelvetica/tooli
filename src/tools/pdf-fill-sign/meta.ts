import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Fill & Sign PDF',
	description:
		'Fill in PDF forms and sign them: draw, type or upload your signature and place it, with dates and text, anywhere on the page.',
	icon: 'signature',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'sign pdf',
		'e-sign',
		'esign',
		'electronic signature',
		'fill pdf form',
		'pdf form filler',
		'acroform',
		'flatten form',
		'add text to pdf',
		'initials',
		'signature',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
