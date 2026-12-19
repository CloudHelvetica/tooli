import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Hash Generator',
	description:
		'Compute MD5, SHA-1, SHA-2, SHA-3, BLAKE2b and BLAKE3 digests (and HMACs) of text or files, all at once.',
	icon: 'hash',
	category: 'encoding',
	also: ['security'],
	keywords: [
		'md5',
		'sha1',
		'sha256',
		'sha384',
		'sha512',
		'sha3',
		'blake2b',
		'blake3',
		'hmac',
		'checksum',
		'digest',
	],
	credits: [{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' }],
});
