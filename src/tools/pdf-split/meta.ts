import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Split PDF',
	description:
		'Extract, remove or reorder pages, or split a PDF into several files by range, page or page count.',
	icon: 'scissors',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'extract pages',
		'remove pages',
		'delete pages',
		'reorder pages',
		'separate pdf',
		'split pages',
		'pdf splitter',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
