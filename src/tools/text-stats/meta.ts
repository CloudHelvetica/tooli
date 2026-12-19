import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Text Statistics',
	description:
		'Count characters, words, sentences, paragraphs, lines and bytes, with an estimated reading time.',
	icon: 'letter-text',
	category: 'documents',
	keywords: ['word count', 'character count', 'counter', 'length', 'reading time', 'bytes', 'wc'],
});
