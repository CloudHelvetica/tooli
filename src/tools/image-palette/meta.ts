import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Colour Palette from Image',
	description:
		'Pull the main colours out of a photo, logo or screenshot, pick any pixel’s colour, and copy them as HEX, CSS variables, Tailwind or JSON.',
	icon: 'palette',
	category: 'images',
	keywords: [
		'color',
		'colour',
		'palette',
		'extract',
		'eyedropper',
		'color picker',
		'dominant colors',
		'swatches',
		'brand colors',
		'hex',
	],
	accepts: ['image/*'],
});
