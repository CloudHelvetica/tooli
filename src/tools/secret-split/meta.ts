import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Secret Splitter',
	description:
		'Split a password or recovery phrase into shares, so that any 3 of 5 (or any number you choose) rebuild it and fewer reveal nothing. Print the shares as QR cards.',
	icon: 'split',
	category: 'security',
	also: ['productivity'],
	keywords: [
		'shamir',
		'secret sharing',
		'sss',
		'split password',
		'recovery phrase',
		'seed phrase',
		'backup',
		'threshold',
		'inheritance',
		'key splitting',
	],
	credits: [
		{
			name: 'shamir-secret-sharing (Privy, audited)',
			url: 'https://github.com/privy-io/shamir-secret-sharing',
		},
		{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' },
		{ name: 'uqr', url: 'https://github.com/unjs/uqr' },
		{ name: 'jsQR', url: 'https://github.com/cozmo/jsQR' },
	],
});
