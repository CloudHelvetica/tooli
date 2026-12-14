import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Protect PDF',
	description:
		'Add a password to a PDF with AES-256 encryption, and optionally restrict printing, copying and editing.',
	icon: 'file-lock',
	category: 'pdf',
	accepts: ['application/pdf', '.pdf'],
	keywords: [
		'password protect pdf',
		'encrypt pdf',
		'lock pdf',
		'pdf password',
		'aes-256',
		'restrict printing',
		'prevent copying',
		'owner password',
		'permissions',
		'secure pdf',
	],
	credits: [
		{ name: 'pdf-lib', url: 'https://pdf-lib.js.org' },
		{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' },
	],
});
