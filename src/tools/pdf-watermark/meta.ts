import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Watermark PDF',
	description:
		'Stamp “CONFIDENTIAL”, “DRAFT” or any text across PDF pages — diagonal or straight, once or tiled, as faint as you like.',
	icon: 'stamp',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: ['watermark', 'stamp', 'confidential', 'draft', 'copy', 'overlay text', 'mark pages', 'sample'],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
