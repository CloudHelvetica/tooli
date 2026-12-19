import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'SVG Optimiser',
	description:
		'Shrink SVG files with SVGO: strip editor data, metadata and comments, round numbers and compare the before and after side by side.',
	icon: 'file-code-2',
	category: 'images',
	accepts: ['image/svg+xml', '.svg'],
	multiple: true,
	keywords: [
		'svgo',
		'svg',
		'optimize',
		'optimise',
		'optimizer',
		'minify',
		'compress',
		'shrink',
		'svgomg',
		'clean svg',
		'inkscape',
		'illustrator',
		'figma',
		'icon',
		'vector',
	],
	credits: [{ name: 'SVGO', url: 'https://svgo.dev' }],
});
