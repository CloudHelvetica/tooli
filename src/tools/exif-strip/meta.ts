import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'EXIF & Metadata Remover',
	description:
		'Strip GPS location, camera details and other hidden metadata from JPEG, PNG and WebP images — without re-compressing them.',
	icon: 'map-pin-off',
	category: 'images',
	accepts: ['image/jpeg', 'image/png', 'image/webp'],
	multiple: true,
	keywords: [
		'exif',
		'gps',
		'location',
		'geotag',
		'metadata',
		'strip',
		'remove',
		'scrub',
		'privacy',
		'xmp',
		'iptc',
		'photo',
		'jpeg',
		'jpg',
		'png',
		'webp',
	],
});
