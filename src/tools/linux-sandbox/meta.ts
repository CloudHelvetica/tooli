import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Linux Sandbox',
	description:
		'Boot Alpine Linux in a PC emulated inside this tab: try commands, move files in and out, and run 32-bit container images, all without a network.',
	icon: 'square-terminal',
	category: 'data',
	labs: true,
	keywords: [
		'linux',
		'alpine',
		'terminal',
		'shell',
		'bash',
		'busybox',
		'virtual machine',
		'vm',
		'emulator',
		'x86',
		'v86',
		'docker',
		'container',
		'docker save',
		'image',
		'wasm',
	],
	credits: [
		{ name: 'v86', url: 'https://github.com/copy/v86' },
		{ name: 'Alpine Linux', url: 'https://alpinelinux.org/' },
		{ name: 'xterm.js', url: 'https://xtermjs.org/' },
	],
});
