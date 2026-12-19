import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Screenshot Beautifier',
	description:
		'Put a screenshot on a gradient background with padding, rounded corners, a shadow and an optional window frame — ready for slides, docs or social posts.',
	icon: 'frame',
	category: 'images',
	accepts: [
		'image/png',
		'image/jpeg',
		'image/webp',
		'image/gif',
		'image/avif',
		'.png',
		'.jpg',
		'.jpeg',
		'.webp',
	],
	keywords: [
		'screenshot',
		'mockup',
		'beautify',
		'background',
		'gradient',
		'shadow',
		'rounded corners',
		'window frame',
		'social image',
		'tweet',
	],
});
