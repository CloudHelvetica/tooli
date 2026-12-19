import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Case Converter',
	description: 'Convert text between camelCase, snake_case, kebab-case, Title Case, slugs and more.',
	icon: 'case-sensitive',
	category: 'documents',
	keywords: [
		'camel',
		'pascal',
		'snake',
		'kebab',
		'constant',
		'uppercase',
		'lowercase',
		'title',
		'slug',
		'rename',
	],
});
