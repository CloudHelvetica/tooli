import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Color Converter',
	description: 'Convert colors between HEX, RGB, HSL and OKLCH, and check WCAG contrast.',
	icon: 'palette',
	category: 'images',
	also: ['web'],
	keywords: ['colour', 'hex', 'rgb', 'hsl', 'oklch', 'oklab', 'contrast', 'wcag', 'a11y', 'picker', 'css'],
});
