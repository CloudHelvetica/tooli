import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Site Preview & Accessibility Check',
	description:
		'Open a folder or zip of a website and see it running, with no web server to set up. Switch pages and screen sizes, spot missing files, and check each page for accessibility problems.',
	icon: 'monitor-check',
	category: 'web',
	accepts: ['.zip', 'application/zip', '.html', '.htm', 'text/html'],
	keywords: [
		'preview',
		'static site',
		'local server',
		'localhost',
		'http server',
		'html preview',
		'accessibility',
		'a11y',
		'wcag',
		'axe',
		'audit',
		'screen reader',
		'contrast',
		'alt text',
		'broken links',
		'responsive',
	],
	network:
		'Off unless you switch it on: the previewed site can then load its own fonts, scripts and data from the internet. Your files are never sent anywhere.',
	credits: [{ name: 'axe-core', url: 'https://github.com/dequelabs/axe-core' }],
});
