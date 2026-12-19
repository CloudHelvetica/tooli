import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'HTML ⇄ Markdown',
	description:
		'Convert HTML, or rich text copied from a web page or document, to clean Markdown, and Markdown back to HTML.',
	icon: 'file-code',
	category: 'data',
	also: ['documents'],
	keywords: [
		'html to markdown',
		'markdown to html',
		'turndown',
		'convert',
		'rich text to markdown',
		'md',
		'gfm',
		'tables',
	],
	credits: [
		{ name: 'Turndown', url: 'https://github.com/mixmark-io/turndown' },
		{ name: 'marked', url: 'https://github.com/markedjs/marked' },
	],
});
