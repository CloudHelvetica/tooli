import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Background Remover',
	description:
		'Cut out the subject of a photo and remove the background, on your device with AI — then save a transparent PNG or put it on a new colour.',
	icon: 'eraser',
	category: 'images',
	keywords: [
		'remove background',
		'background eraser',
		'cut out',
		'cutout',
		'transparent',
		'png',
		'remove bg',
		'ai',
		'product photo',
		'portrait',
	],
	accepts: ['image/*', '.heic', '.heif'],
	credits: [
		{ name: 'U²-Net', url: 'https://github.com/xuebinqin/U-2-Net' },
		{ name: 'rembg (silueta model)', url: 'https://github.com/danielgatis/rembg' },
		{ name: 'ONNX Runtime', url: 'https://onnxruntime.ai' },
	],
});
