import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Encrypt Files',
	description:
		'Encrypt and decrypt files of any size with a passphrase or public keys, in the open age format — on your device.',
	icon: 'file-lock',
	category: 'productivity',
	also: ['security'],
	accepts: ['*/*'],
	multiple: true,
	keywords: [
		'age',
		'rage',
		'encrypt file',
		'decrypt file',
		'password protect file',
		'passphrase',
		'public key',
		'age1',
		'age-keygen',
		'x25519',
		'scrypt',
		'chacha20',
		'armor',
		'armour',
		'.age',
		'secure file',
	],
	credits: [{ name: 'typage (age-encryption)', url: 'https://github.com/FiloSottile/typage' }],
});
