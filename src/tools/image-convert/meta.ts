import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Image Converter & Compressor',
	description:
		'Convert images (including iPhone HEIC photos) to JPEG, WebP or PNG, shrink their file size and resize them — without uploading them anywhere.',
	icon: 'image-down',
	category: 'images',
	accepts: ['image/*', '.heic', '.heif'],
	multiple: true,
	keywords: [
		'compress',
		'compressor',
		'resize',
		'resizer',
		'convert',
		'shrink',
		'optimize',
		'quality',
		'jpg',
		'jpeg',
		'png',
		'webp',
		'avif',
		'heic',
		'heif',
		'heic to jpg',
		'gif',
		'svg to png',
		'png to jpg',
		'webp to png',
	],
	credits: [{ name: 'heic-to (libheif)', url: 'https://github.com/hoppergee/heic-to' }],
});
