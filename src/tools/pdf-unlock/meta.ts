import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Unlock PDF',
	description:
		'Remove the password and restrictions from a PDF you know the password to, so it opens and prints anywhere.',
	icon: 'lock-open',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'remove pdf password',
		'decrypt pdf',
		'unlock pdf',
		'pdf password remover',
		'remove restrictions',
		'enable printing',
		'enable copying',
		'owner password',
		'secured pdf',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
