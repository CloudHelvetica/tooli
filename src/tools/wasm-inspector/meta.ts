import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'WebAssembly Inspector',
	description:
		'Open a .wasm file to see what it imports and exports, which functions take the most space and what built it, then read it as text. Also turns WebAssembly text (WAT) into a binary.',
	icon: 'cpu',
	category: 'data',
	also: ['web'],
	accepts: ['.wasm', '.wat', 'application/wasm'],
	keywords: [
		'wasm',
		'webassembly',
		'wat',
		'wast',
		'wasm2wat',
		'wat2wasm',
		'disassemble',
		'decompile',
		'imports',
		'exports',
		'wabt',
		'twiggy',
		'binary size',
		'wasi',
		'emscripten',
		'wasm-bindgen',
	],
	credits: [{ name: 'WABT', url: 'https://github.com/WebAssembly/wabt' }],
});
