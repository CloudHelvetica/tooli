import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Image Upscaler',
	description:
		'Enlarge a photo or picture 2× or 4× with AI that adds sharp detail instead of blur — on your device, without uploading it.',
	icon: 'scaling',
	category: 'images',
	accepts: ['image/*', '.heic', '.heif'],
	keywords: [
		'upscale',
		'upscaler',
		'enlarge image',
		'increase resolution',
		'super resolution',
		'ai upscale',
		'enhance',
		'sharpen',
		'esrgan',
		'4x',
		'2x',
		'hd',
	],
	credits: [
		{ name: 'Real-ESRGAN (BSD-3-Clause)', url: 'https://github.com/xinntao/Real-ESRGAN' },
		{ name: 'ONNX Runtime', url: 'https://onnxruntime.ai' },
	],
});
