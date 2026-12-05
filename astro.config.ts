import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

// `SITE_URL` / `BASE_PATH` let any host (GitHub Pages, Netlify, a subfolder…)
// build the site without touching code.
const base = process.env.BASE_PATH || '/';
const withBase = (path: string) => `${base.replace(/\/$/, '')}${path}`;

export default defineConfig({
	site: process.env.SITE_URL || 'https://tooli.tools',
	base,
	trailingSlash: 'ignore',
	output: 'static',
	integrations: [sitemap()],
	// Old URLs from v1 keep working. Destinations are not base-prefixed by Astro.
	redirects: {
		'/character_counter': withBase('/text-stats'),
		'/url-percent-encoding': withBase('/url-encode'),
		'/json-xml-converter': withBase('/json-xml'),
	},
	vite: {
		plugins: [tailwindcss()],
	},
});
