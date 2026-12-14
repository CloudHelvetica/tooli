import { VIDEO_ACCEPTS } from '~/lib/media-info';
import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Video to GIF',
	description:
		'Turn part of a video into an animated GIF: pick the moment, frame rate, size, speed, loop and colours — on your device, without uploading it.',
	icon: 'image-play',
	category: 'media',
	accepts: VIDEO_ACCEPTS,
	keywords: [
		'gif maker',
		'make gif',
		'animated gif',
		'mp4 to gif',
		'webm to gif',
		'mov to gif',
		'video to animation',
		'clip to gif',
		'gif converter',
		'reaction gif',
	],
	credits: [
		{ name: 'gifenc (MIT)', url: 'https://github.com/mattdesl/gifenc' },
		{ name: 'Mediabunny (MPL-2.0)', url: 'https://github.com/Vanilagy/mediabunny' },
	],
});
