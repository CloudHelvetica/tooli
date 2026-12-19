import { AUDIO_ACCEPTS, VIDEO_ACCEPTS } from '~/lib/media-info';
import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Remove Silence from Audio',
	description:
		'Cut the silence from the start and end of a recording, or shorten every long pause in a voice note, podcast or lecture — on your device.',
	icon: 'audio-lines',
	category: 'media',
	accepts: [...AUDIO_ACCEPTS, ...VIDEO_ACCEPTS],
	keywords: [
		'remove silence',
		'trim silence',
		'cut pauses',
		'shorten pauses',
		'silence remover',
		'podcast',
		'voice memo',
		'dead air',
		'audio trimmer',
		'truncate silence',
	],
	credits: [{ name: 'Mediabunny (MPL-2.0)', url: 'https://github.com/Vanilagy/mediabunny' }],
});
