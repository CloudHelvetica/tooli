import type { AstroIntegration } from 'astro';
import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES: Record<string, string> = {
	'.wasm': 'application/wasm',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.icc': 'application/vnd.iccprofile',
	'.json': 'application/json',
};

/**
 * Serves folders from `node_modules` at fixed URLs under the site's base path, for libraries
 * that fetch data files at run time (pdf.js fonts, character maps and decoders). In dev a
 * middleware reads them in place; a build copies them into the output, so the site never
 * depends on a CDN.
 *
 *   vendorAssets({ 'vendor/pdfjs/cmaps': 'node_modules/pdfjs-dist/cmaps' })
 */
export function vendorAssets(folders: Record<string, string>): AstroIntegration {
	let root = process.cwd();
	let base = '/';
	return {
		name: 'tooli:vendor-assets',
		hooks: {
			'astro:config:done': ({ config }) => {
				root = fileURLToPath(config.root);
				base = config.base.endsWith('/') ? config.base : `${config.base}/`;
			},
			'astro:server:setup': ({ server }) => {
				server.middlewares.use((req, res, next) => {
					const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
					if (!path.startsWith(base)) return next();
					const relative = path.slice(base.length);
					for (const [prefix, from] of Object.entries(folders)) {
						if (!relative.startsWith(`${prefix}/`)) continue;
						const dir = resolve(root, from);
						const file = normalize(join(dir, relative.slice(prefix.length + 1)));
						if (!file.startsWith(dir + sep) || !existsSync(file) || !statSync(file).isFile()) break;
						res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
						createReadStream(file).pipe(res);
						return;
					}
					next();
				});
			},
			'astro:build:done': ({ dir }) => {
				const out = fileURLToPath(dir);
				for (const [prefix, from] of Object.entries(folders)) {
					// A folder another integration builds may be missing (e.g. the download failed).
					if (existsSync(resolve(root, from)))
						cpSync(resolve(root, from), join(out, prefix), { recursive: true });
				}
			},
		},
	};
}
