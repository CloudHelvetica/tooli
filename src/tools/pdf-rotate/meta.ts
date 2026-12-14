import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Rotate PDF',
	description:
		'Turn all or some pages of a PDF by 90° or 180°, or click pages to turn them — bookmarks, forms and metadata stay intact.',
	icon: 'rotate-cw',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: ['rotate pages', 'turn pdf', 'flip pdf', 'landscape', 'portrait', 'sideways'],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
