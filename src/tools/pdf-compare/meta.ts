import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Compare PDFs',
	description:
		'See what changed between two versions of a PDF: text added, removed and changed on each page, and differences in the pages’ look highlighted.',
	icon: 'git-compare-arrows',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	multiple: true,
	keywords: [
		'compare pdf',
		'pdf diff',
		'difference between pdfs',
		'compare documents',
		'what changed',
		'track changes',
		'visual diff',
		'compare versions',
	],
	credits: [
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
		{ name: 'jsdiff', url: 'https://github.com/kpdecker/jsdiff' },
	],
});
