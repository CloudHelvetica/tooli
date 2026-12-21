import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Network Speed & NAT Test',
	description:
		'Measure the real speed, ping and jitter between two of your own devices (a Wi-Fi or LAN speed test with no server in between), and check whether your router’s NAT lets other devices connect to you directly.',
	icon: 'gauge',
	category: 'web',
	keywords: [
		'speed test',
		'lan speed',
		'wifi speed',
		'network speed',
		'iperf',
		'throughput',
		'ping',
		'jitter',
		'latency',
		'nat type',
		'nat test',
		'symmetric nat',
		'strict nat',
		'stun',
		'webrtc',
		'public ip',
		'cgnat',
		'p2p',
	],
	network:
		'The NAT check asks public STUN servers (Google, Cloudflare) what address this device appears to have. The speed test sends test data directly between your two devices over an encrypted WebRTC connection; to find each other they post encrypted connection details to public Nostr relays.',
	credits: [{ name: 'Trystero', url: 'https://github.com/dmotz/trystero' }],
});
