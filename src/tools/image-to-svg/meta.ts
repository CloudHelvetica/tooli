import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Image to SVG',
	description:
		'Trace a logo, icon, sketch or drawing into a scalable SVG vector, in colour or black and white, on your device.',
	icon: 'pen-tool',
	category: 'images',
	accepts: [
		'image/png',
		'image/jpeg',
		'image/webp',
		'image/gif',
		'image/bmp',
		'.png',
		'.jpg',
		'.jpeg',
		'.webp',
		'.bmp',
	],
	keywords: [
		'vectorize',
		'vectorise',
		'png to svg',
		'jpg to svg',
		'trace',
		'image trace',
		'vector',
		'logo to svg',
		'raster to vector',
		'potrace',
	],
	credits: [
		{ name: 'imagetracerjs (public domain)', url: 'https://github.com/jankovicsandras/imagetracerjs' },
	],
});
