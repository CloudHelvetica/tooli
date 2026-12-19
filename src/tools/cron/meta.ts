import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Cron Explainer',
	description: 'Translate a cron expression into plain English and preview its next run times.',
	icon: 'calendar-clock',
	category: 'generators',
	keywords: ['crontab', 'schedule', 'cronjob', 'next run', 'expression', 'scheduler'],
	credits: [{ name: 'cRonstrue', url: 'https://github.com/bradymholt/cRonstrue' }],
});
