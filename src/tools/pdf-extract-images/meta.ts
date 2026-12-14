import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Extract Images from PDF',
	description:
		'Save the pictures inside a PDF as image files: photos exactly as they are stored, everything else as lossless PNG — one at a time or all in a ZIP.',
	icon: 'file-image',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'extract images',
		'save images from pdf',
		'pdf images',
		'pdf pictures',
		'get photos out of pdf',
		'pdf to jpg',
		'pdf to png',
		'export images',
		'embedded images',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
