import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { LINUX_IMAGE_DIR, linuxImage } from './src/integrations/linux-image';
import { serviceWorker } from './src/integrations/service-worker';
import { vendorAssets } from './src/integrations/vendor-assets';

// `SITE_URL` / `BASE_PATH` let any host (GitHub Pages, Netlify, a subfolder…)
// build the site without touching code.
const base = process.env.BASE_PATH || '/';
const withBase = (path: string) => `${base.replace(/\/$/, '')}${path}`;

export default defineConfig({
	site: process.env.SITE_URL || 'https://tooli.tools',
	base,
	trailingSlash: 'ignore',
	output: 'static',
	integrations: [
		sitemap(),
		// The Linux sandbox's kernel and RAM disk, built from Alpine Linux; see the integration.
		linuxImage(),
		// Data files pdf.js fetches at run time, served from our own origin so PDFs render offline.
		vendorAssets({
			'vendor/pdfjs/cmaps': 'node_modules/pdfjs-dist/cmaps',
			'vendor/pdfjs/standard_fonts': 'node_modules/pdfjs-dist/standard_fonts',
			'vendor/pdfjs/wasm': 'node_modules/pdfjs-dist/wasm',
			'vendor/pdfjs/iccs': 'node_modules/pdfjs-dist/iccs',
			'vendor/linux': LINUX_IMAGE_DIR,
		}),
		// Offline support and the installed app's file and share handling; see src/integrations/sw-template.js.
		serviceWorker(),
	],
	// Old URLs from v1 keep working. Destinations are not base-prefixed by Astro.
	redirects: {
		'/character_counter': withBase('/text-stats'),
		'/url-percent-encoding': withBase('/url-encode'),
		'/json-xml-converter': withBase('/json-xml'),
	},
	vite: {
		plugins: [tailwindcss()],
		// The HEIC decoder (libheif in WebAssembly, ~3.2 MB) is one lazily loaded chunk by design.
		build: { chunkSizeWarningLimit: 3500 },
	},
});
