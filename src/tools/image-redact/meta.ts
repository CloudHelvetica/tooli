import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Crop, Rotate & Redact Image',
	description:
		'Crop, rotate and flip screenshots and photos, and black out names, emails or faces before you share them — the saved image keeps no metadata.',
	icon: 'square-dashed-mouse-pointer',
	category: 'images',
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
		'rotate image',
		'flip image',
		'mirror image',
		'turn photo',
		'screenshot',
		'privacy',
		'anonymize',
		'mask',
	],
});
