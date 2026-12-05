import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'JSON ⇄ XML',
	description: 'Convert JSON to XML and XML to JSON, keeping attributes intact.',
	icon: 'code-xml',
	category: 'data',
	keywords: ['json', 'xml', 'convert', 'json to xml', 'xml to json', 'attributes', 'soap', 'rss'],
	credits: [{ name: 'fast-xml-parser', url: 'https://github.com/NaturalIntelligence/fast-xml-parser' }],
});
