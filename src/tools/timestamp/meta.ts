import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Unix Timestamp',
	description: 'Convert Unix timestamps to dates and back, in seconds, milliseconds, micro- or nanoseconds.',
	icon: 'clock',
	category: 'generators',
	keywords: ['epoch', 'unix time', 'date', 'iso 8601', 'rfc 2822', 'utc', 'milliseconds', 'posix'],
});
