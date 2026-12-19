import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Date Calculator',
	description:
		'Count the days, weeks, months and working days between two dates, or add and subtract days, working days, months and years.',
	icon: 'calendar-range',
	category: 'productivity',
	keywords: [
		'days between',
		'date difference',
		'business days',
		'working days',
		'weekdays',
		'add days',
		'countdown',
		'age',
		'duration',
		'deadline',
	],
});
