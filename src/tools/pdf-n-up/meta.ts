import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Pages per Sheet',
	description:
		'Print 2, 4, 9 or 16 PDF pages on each sheet, or turn a PDF into a booklet you can fold — on A4, Letter or any paper size.',
	icon: 'layout-grid',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'n-up',
		'2 up',
		'4 up',
		'multiple pages per sheet',
		'booklet',
		'imposition',
		'saddle stitch',
		'zine',
		'handout',
		'save paper',
		'print',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
