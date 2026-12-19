import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Text Diff',
	description: 'Compare two texts and highlight what was added and removed, by line, word or character.',
	icon: 'diff',
	category: 'documents',
	keywords: ['compare', 'difference', 'changes', 'unified', 'patch', 'merge'],
	credits: [{ name: 'jsdiff', url: 'https://github.com/kpdecker/jsdiff' }],
});
