import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'PDF to Black & White',
	description:
		'Turn a colour PDF grey for printing — text stays sharp and selectable — or into pure black and white scans.',
	icon: 'contrast',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'grayscale pdf',
		'greyscale pdf',
		'black and white pdf',
		'pdf to grayscale',
		'remove colour',
		'remove color',
		'print without colour ink',
		'monochrome',
		'desaturate',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
