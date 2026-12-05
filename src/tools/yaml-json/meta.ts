import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'YAML ⇄ JSON',
	description: 'Convert YAML to JSON and JSON to YAML, with multi-document support.',
	icon: 'file-json',
	category: 'data',
	keywords: ['yaml', 'yml', 'json', 'convert', 'yaml to json', 'json to yaml', 'kubernetes', 'config'],
	credits: [{ name: 'yaml', url: 'https://eemeli.org/yaml/' }],
});
