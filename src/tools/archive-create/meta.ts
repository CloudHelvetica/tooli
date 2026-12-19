import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Encrypted 7z & ZIP Maker',
	description:
		'Pack files into a 7z or ZIP archive protected with AES-256 and a password, using 7-Zip in your browser. Nothing is uploaded.',
	icon: 'file-lock-2',
	category: 'security',
	also: ['productivity'],
	accepts: ['*/*'],
	multiple: true,
	keywords: [
		'7z',
		'7-zip',
		'zip',
		'password protect zip',
		'encrypt zip',
		'aes-256',
		'aes',
		'compress',
		'archive',
		'create 7z',
		'make zip',
		'encrypted archive',
		'secure zip',
		'header encryption',
	],
	credits: [
		{ name: '7-Zip', url: 'https://www.7-zip.org/' },
		{ name: '7z-wasm', url: 'https://github.com/use-strict/7z-wasm' },
	],
});
