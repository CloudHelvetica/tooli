import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'PDF to Text',
	description:
		'Copy the text out of a PDF as plain text — line by line or joined into paragraphs, with hyphenated words put back together.',
	icon: 'file-type',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'extract text',
		'pdf to txt',
		'copy text from pdf',
		'pdftotext',
		'convert pdf to text',
		'pdf text extractor',
		'plain text',
	],
	credits: [{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' }],
});
