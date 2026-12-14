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

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/**
 * Serves files from `node_modules` at fixed URLs under the site's base path, for libraries
 * that fetch code or data at run time (pdf.js fonts, character maps and decoders; the OCR
 * engine and its language data). Each entry maps a URL path to a folder, served whole, or to
 * a single file, so a package's other files stay out of the site. In dev a middleware reads
 * them in place; a build copies them into the output, so the site never depends on a CDN.
 *
 *   vendorAssets({
 *     'vendor/pdfjs/cmaps': 'node_modules/pdfjs-dist/cmaps',
 *     'vendor/tesseract/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
 *   })
 */
export function vendorAssets(entries: Record<string, string>): AstroIntegration {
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
					for (const [prefix, from] of Object.entries(entries)) {
						const source = resolve(root, from);
						let file: string;
						if (relative === prefix && isFile(source)) {
							file = source;
						} else if (relative.startsWith(`${prefix}/`)) {
							file = normalize(join(source, relative.slice(prefix.length + 1)));
							if (!file.startsWith(source + sep) || !isFile(file)) break;
						} else {
							continue;
						}
						res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
						createReadStream(file).pipe(res);
						return;
					}
					next();
				});
			},
			'astro:build:done': ({ dir }) => {
				const out = fileURLToPath(dir);
				for (const [prefix, from] of Object.entries(entries)) {
					// A folder another integration builds may be missing (e.g. the download failed).
					if (existsSync(resolve(root, from)))
						cpSync(resolve(root, from), join(out, prefix), { recursive: true });
				}
			},
		},
	};
}
