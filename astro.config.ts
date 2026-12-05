import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

// `SITE_URL` / `BASE_PATH` let any host (GitHub Pages, Netlify, a subfolder…)
// build the site without touching code. CI may also pass `--site` / `--base`.
export default defineConfig({
	site: process.env.SITE_URL || 'https://tooli.tools',
	base: process.env.BASE_PATH || '/',
	trailingSlash: 'ignore',
	output: 'static',
	integrations: [sitemap()],
	// Old URLs from v1 keep working.
	redirects: {
		'/character_counter': '/text-stats',
		'/url-percent-encoding': '/url-encode',
		'/json-xml-converter': '/json-xml',
	},
	vite: {
		plugins: [tailwindcss()],
	},
});
