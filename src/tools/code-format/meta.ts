import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'HTML, CSS & JS Formatter',
	description:
		'Beautify messy or minified HTML, CSS and JavaScript, or minify it to the smallest size, and see how many bytes you saved.',
	icon: 'code-xml',
	category: 'data',
	keywords: [
		'beautify',
		'pretty print',
		'prettify',
		'minify',
		'uglify',
		'compress',
		'html',
		'css',
		'javascript',
		'js',
		'format',
		'indent',
	],
	credits: [
		{ name: 'js-beautify', url: 'https://github.com/beautifier/js-beautify' },
		{ name: 'Terser', url: 'https://terser.org' },
		{ name: 'CSSO', url: 'https://github.com/css/csso' },
	],
});
