import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Crop & Redact Image',
	description:
		'Crop screenshots and photos and black out names, emails or faces before you share them — the saved image keeps no metadata.',
	icon: 'square-dashed-mouse-pointer',
	category: 'files',
	accepts: ['image/*', '.heic', '.heif'],
	keywords: [
		'redact',
		'censor',
		'black out',
		'blur',
		'pixelate',
		'mosaic',
		'hide',
		'crop',
		'screenshot',
		'privacy',
		'anonymize',
		'mask',
	],
});
