import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'HTML Entities',
	description: 'Escape text for safe use in HTML, or turn named and numeric entities back into characters.',
	icon: 'code-xml',
	category: 'encoding',
	keywords: ['escape', 'unescape', 'html encode', 'html decode', 'amp', 'nbsp', 'entity', 'xss'],
});
