import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'PDF to Images',
	description:
		'Turn PDF pages into PNG or JPEG images at the resolution you choose — one page, or every page in a ZIP.',
	icon: 'images',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'pdf to jpg',
		'pdf to jpeg',
		'pdf to png',
		'pdf to image',
		'convert pdf',
		'export pages',
		'rasterize',
		'render pdf',
		'pdf page screenshot',
		'dpi',
	],
	credits: [{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' }],
});
