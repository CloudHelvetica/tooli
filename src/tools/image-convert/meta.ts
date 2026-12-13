import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Image Converter & Compressor',
	description:
		'Convert images to JPEG, WebP or PNG, shrink their file size and resize them — without uploading them anywhere.',
	icon: 'image-down',
	category: 'files',
	accepts: ['image/*'],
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
		'gif',
		'svg to png',
		'png to jpg',
		'webp to png',
	],
});
