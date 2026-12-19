import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'EPUB to Text & Markdown',
	description:
		'Turn an e-book (EPUB) into clean Markdown or plain text, chapter by chapter, with its title and author — to read, search, quote or print.',
	icon: 'book-open-text',
	category: 'documents',
	accepts: ['application/epub+zip', '.epub'],
	keywords: [
		'epub',
		'ebook',
		'e-book',
		'epub to txt',
		'epub to markdown',
		'epub to text',
		'extract text',
		'book',
		'kindle',
	],
	credits: [
		{ name: 'Turndown', url: 'https://github.com/mixmark-io/turndown' },
		{ name: 'fast-xml-parser', url: 'https://github.com/NaturalIntelligence/fast-xml-parser' },
	],
});
