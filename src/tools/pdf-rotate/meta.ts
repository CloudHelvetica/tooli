import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Rotate PDF',
	description:
		'Turn all or some pages of a PDF by 90° or 180° and save it — bookmarks, forms and metadata stay intact.',
	icon: 'rotate-cw',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: ['rotate pages', 'turn pdf', 'flip pdf', 'landscape', 'portrait', 'sideways'],
	credits: [{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' }],
});
