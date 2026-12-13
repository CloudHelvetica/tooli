import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JSON Formatter',
	description: 'Validate, pretty-print, minify and sort JSON with precise error locations.',
	icon: 'braces',
	category: 'data',
	keywords: ['json', 'format', 'prettify', 'beautify', 'minify', 'validate', 'lint', 'sort keys'],
});
