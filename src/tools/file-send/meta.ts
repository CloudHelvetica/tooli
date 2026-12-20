import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'File Send',
	description:
		'Send files and text straight from one device to another, any size, with a short code or a QR code. Nothing is uploaded: files go directly between the two browsers, encrypted.',
	icon: 'send',
	category: 'productivity',
	also: ['web'],
	keywords: [
		'share',
		'transfer',
		'airdrop',
		'p2p',
		'peer to peer',
		'webrtc',
		'send to phone',
		'large files',
		'wormhole',
		'snapdrop',
		'pairdrop',
		'nearby',
	],
	network:
		'Files and text go directly between the two devices over an encrypted WebRTC connection. To find each other, connecting with a code posts encrypted connection details to public Nostr relays, and both ways ask public STUN servers (Google, Cloudflare) for this device’s public address. Connecting “without a relay” uses no relays at all.',
	credits: [
		{ name: 'Trystero', url: 'https://github.com/dmotz/trystero' },
		{ name: '@noble/hashes', url: 'https://github.com/paulmillr/noble-hashes' },
		{ name: 'uqr', url: 'https://github.com/unjs/uqr' },
		{ name: 'jsQR', url: 'https://github.com/cozmo/jsQR' },
	],
});
