import { AUDIO_ACCEPTS, VIDEO_ACCEPTS } from '~/lib/media-info';
import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Trim & Convert Audio/Video',
	description:
		'Cut a clip out of a video or audio file, convert it to MP4, WebM, M4A, Ogg or WAV, shrink it or take out the sound — on your device, without uploading it.',
	icon: 'scissors',
	category: 'media',
	accepts: [...VIDEO_ACCEPTS, ...AUDIO_ACCEPTS],
	keywords: [
		'trim video',
		'cut video',
		'clip',
		'trim audio',
		'cut mp3',
		'convert video',
		'mp4 to webm',
		'webm to mp4',
		'mov to mp4',
		'mkv to mp4',
		'extract audio',
		'video to audio',
		'remove audio',
		'mute video',
		'compress video',
		'resize video',
		'reduce video size',
		'wav',
		'flac',
		'ogg',
	],
	credits: [{ name: 'Mediabunny (MPL-2.0)', url: 'https://github.com/Vanilagy/mediabunny' }],
});
