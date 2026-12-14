import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JSON to Schema & Types',
	description:
		'Infer a JSON Schema (draft 2020-12) and TypeScript types from JSON samples: optional, nullable and union types included.',
	icon: 'list-tree',
	category: 'data',
	keywords: [
		'json schema',
		'typescript',
		'interface',
		'types',
		'infer',
		'generate',
		'json to typescript',
		'json to schema',
		'draft 2020-12',
		'quicktype',
	],
});
