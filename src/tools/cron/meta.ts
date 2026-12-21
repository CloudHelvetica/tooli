import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Cron Explainer',
	description: 'Translate a cron expression into plain English and see its next run times on a calendar.',
	icon: 'calendar-clock',
	category: 'generators',
	keywords: ['crontab', 'schedule', 'cronjob', 'next run', 'expression', 'scheduler', 'calendar'],
	credits: [{ name: 'cRonstrue', url: 'https://github.com/bradymholt/cRonstrue' }],
});
