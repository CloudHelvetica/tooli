import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Hex Viewer & Editor',
	description:
		'Look at any file byte by byte, however large: search, read values, find text and hidden compressed parts, change bytes, and see what Linux, Windows and macOS programs are made of.',
	icon: 'binary',
	category: 'encoding',
	also: ['security'],
	accepts: ['*/*'],
	keywords: [
		'hex',
		'hex editor',
		'hex dump',
		'hexdump',
		'xxd',
		'binary',
		'bytes',
		'elf',
		'pe',
		'exe',
		'dll',
		'mach-o',
		'dylib',
		'readelf',
		'objdump',
		'checksec',
		'strings',
		'entropy',
		'reverse engineering',
		'firmware',
		'magic number',
	],
});
