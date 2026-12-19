import { defineTool } from '~/lib/tool';

export default defineTool({
	title: 'Favicon Generator',
	description:
		'Make favicon.ico, Apple and Android icons, a maskable icon and site.webmanifest from a picture, an SVG, letters or an emoji.',
	icon: 'app-window',
	category: 'images',
	also: ['web'],
	accepts: ['image/*', '.svg'],
	keywords: [
		'favicon',
		'ico',
		'icon',
		'apple touch icon',
		'android chrome',
		'maskable',
		'pwa',
		'webmanifest',
		'manifest',
		'site icon',
		'tab icon',
		'emoji favicon',
		'letter',
		'logo',
	],
});
