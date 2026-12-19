import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Image Collage',
	description:
		'Combine photos and screenshots side by side, stacked or in a grid, with spacing, rounded corners and a background colour — then save one image.',
	icon: 'layout-grid',
	category: 'images',
	keywords: [
		'collage',
		'combine images',
		'merge images',
		'join images',
		'side by side',
		'stitch',
		'grid',
		'montage',
		'photo grid',
		'before and after',
	],
	accepts: ['image/*'],
	multiple: true,
});
