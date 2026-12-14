import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Images to PDF',
	description:
		'Turn photos, scans and screenshots into one PDF — A4, Letter or image-sized pages, the right way up, without camera data.',
	icon: 'images',
	category: 'pdf',
	accepts: ['image/*', '.heic', '.heif'],
	multiple: true,
	keywords: [
		'jpg to pdf',
		'png to pdf',
		'photo to pdf',
		'image to pdf',
		'scan to pdf',
		'webp to pdf',
		'convert',
	],
	credits: [{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' }],
});
