import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Markdown Preview',
	description:
		'Write Markdown and see the rendered result live, with GitHub-flavoured tables and task lists.',
	icon: 'file-text',
	category: 'text',
	keywords: ['md', 'gfm', 'render', 'html', 'readme', 'preview', 'commonmark'],
	credits: [
		{ name: 'marked', url: 'https://github.com/markedjs/marked' },
		{ name: 'DOMPurify', url: 'https://github.com/cure53/DOMPurify' },
	],
});
