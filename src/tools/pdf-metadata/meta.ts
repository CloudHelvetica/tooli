import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'PDF Metadata Remover',
	description:
		'See and remove the hidden author, software, dates and XMP data in a PDF, or edit the title and other fields.',
	icon: 'file-lock',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'pdf metadata',
		'remove author',
		'pdf properties',
		'document properties',
		'xmp',
		'anonymize pdf',
		'pdf privacy',
		'edit pdf title',
		'clean multiple pdfs',
	],
	credits: [{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' }],
});
