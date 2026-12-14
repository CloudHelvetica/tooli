import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Add Page Numbers',
	description:
		'Number the pages of a PDF — “Page 1 of 9”, Bates numbers or any header or footer text, placed where you choose.',
	icon: 'list-ordered',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'page numbers',
		'number pages',
		'paginate',
		'pagination',
		'bates numbering',
		'header',
		'footer',
		'page x of y',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
