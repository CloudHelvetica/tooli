import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Organise PDF Pages',
	description:
		'Drag pages into a new order, turn, delete, duplicate or add blank pages, and pull in pages from other PDFs — links, bookmarks, comments and form fields stay intact.',
	icon: 'file-stack',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'organize pdf',
		'reorder pages',
		'rearrange pages',
		'sort pages',
		'move pages',
		'delete pages',
		'remove pages',
		'duplicate pages',
		'insert blank page',
		'add pages',
		'page order',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
