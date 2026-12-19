import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Mermaid Diagram Editor',
	description:
		'Write Mermaid flowcharts, sequence, class, state and ER diagrams, Gantt charts and more with a live preview, then save them as SVG or PNG.',
	icon: 'workflow',
	category: 'generators',
	also: ['documents'],
	keywords: [
		'mermaid',
		'diagram',
		'flowchart',
		'flow chart',
		'sequence diagram',
		'class diagram',
		'state diagram',
		'er diagram',
		'entity relationship',
		'gantt',
		'pie chart',
		'mindmap',
		'mind map',
		'timeline',
		'git graph',
		'uml',
		'chart',
		'svg',
		'png',
	],
	credits: [{ name: 'Mermaid', url: 'https://mermaid.js.org' }],
});
