import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'File Type Detector',
	description:
		'Find out what a file really is from its contents, not its name — and spot programs disguised as documents.',
	icon: 'file-search',
	category: 'productivity',
	accepts: ['*/*'],
	multiple: true,
	keywords: [
		'magic number',
		'file signature',
		'mime type',
		'extension',
		'identify',
		'what is this file',
		'hex',
		'header',
		'malware',
		'disguised',
		'unknown file',
	],
});
