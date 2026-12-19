import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Markdown to PDF',
	description:
		'Turn Markdown into a clean, printable PDF with headings, tables, code and page numbers — choose the paper size and style, then save.',
	icon: 'file-down',
	category: 'documents',
	also: ['pdf'],
	keywords: ['markdown', 'md', 'pdf', 'convert', 'export', 'print', 'readme', 'document', 'md to pdf'],
	accepts: ['.md', '.markdown', 'text/markdown'],
	credits: [
		{ name: 'marked', url: 'https://marked.js.org' },
		{ name: 'DOMPurify', url: 'https://github.com/cure53/DOMPurify' },
	],
});
