import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Compress PDF',
	description:
		'Make a PDF smaller: shrink oversized photos to the resolution they are shown at and strip wasted data, keeping text sharp.',
	icon: 'shrink',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'compress pdf',
		'reduce pdf size',
		'shrink pdf',
		'make pdf smaller',
		'optimize pdf',
		'pdf file size',
		'downsample images',
		'email pdf',
		'compress multiple pdfs',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
