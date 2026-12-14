import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Crop & Resize PDF',
	description:
		'Trim margins from PDF pages — by measurement or by finding the white space automatically — and fit pages onto A4, Letter or any paper size.',
	icon: 'crop',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'crop pdf',
		'trim pdf',
		'remove margins',
		'white margins',
		'resize pdf',
		'change page size',
		'scale pdf',
		'a4 to letter',
		'letter to a4',
		'fit to page',
		'paper size',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: 'PDF.js', url: 'https://mozilla.github.io/pdf.js/' },
	],
});
