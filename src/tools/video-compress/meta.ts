import { VIDEO_ACCEPTS } from '~/lib/media-info';
import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Video Compressor',
	description:
		'Shrink a video to fit a size limit — for email, Discord, WhatsApp or a form upload — picking the bitrate and resolution for you, without uploading it.',
	icon: 'file-video',
	category: 'media',
	accepts: VIDEO_ACCEPTS,
	keywords: [
		'compress video',
		'reduce video size',
		'shrink video',
		'video size limit',
		'make video smaller',
		'discord video',
		'email video',
		'whatsapp video',
		'mp4 compressor',
		'25 mb',
		'10 mb',
		'target size',
	],
	credits: [{ name: 'Mediabunny (MPL-2.0)', url: 'https://github.com/Vanilagy/mediabunny' }],
});
