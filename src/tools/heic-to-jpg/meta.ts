import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'HEIC to JPG',
	description:
		'Convert iPhone HEIC photos to JPG, PNG or WebP in any browser — on your device, with the location data removed.',
	icon: 'images',
	category: 'images',
	accepts: ['.heic', '.heif', 'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'],
	multiple: true,
	keywords: [
		'heic',
		'heif',
		'heic to jpg',
		'heic to jpeg',
		'heic to png',
		'iphone',
		'ios',
		'apple',
		'photo',
		'convert',
		'converter',
		'windows',
	],
	credits: [{ name: 'heic-to (libheif)', url: 'https://github.com/hoppergee/heic-to' }],
});
