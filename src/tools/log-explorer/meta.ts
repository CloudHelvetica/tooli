import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Log Explorer',
	description:
		'Drop a big log file to search and filter it, spot spikes on a timeline and see repeated errors grouped together, without uploading it.',
	icon: 'scroll-text',
	category: 'data',
	also: ['web'],
	accepts: ['.log', '.txt', '.out', '.err', '.jsonl', '.ndjson', '.gz', 'text/plain'],
	keywords: [
		'log',
		'logs',
		'log viewer',
		'log analyzer',
		'log analyser',
		'error',
		'stack trace',
		'exception',
		'timeline',
		'grep',
		'filter',
		'access log',
		'nginx',
		'apache',
		'syslog',
		'json logs',
		'ndjson',
		'log4j',
		'tail',
	],
});
