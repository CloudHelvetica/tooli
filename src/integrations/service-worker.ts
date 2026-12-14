import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files above this size are cached the first time they are used rather than up front. */
const PRECACHE_LIMIT = 1.5 * 1024 * 1024;

const SKIP = [/^sw\.js$/, /^vendor\//, /^sitemap.*\.xml$/, /^robots\.txt$/, /\.map$/];

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

/**
 * Writes `sw.js` into the build: a service worker that caches every page and asset of this
 * version so the site works offline, and receives files shared to the installed app.
 * Its version is a hash of the precached files, so any change to the site updates it.
 */
export function serviceWorker(): AstroIntegration {
	let base = '/';
	let root = process.cwd();
	return {
		name: 'tooli:service-worker',
		hooks: {
			'astro:config:done': ({ config }) => {
				root = fileURLToPath(config.root);
				base = config.base.endsWith('/') ? config.base : `${config.base}/`;
			},
			'astro:build:done': ({ dir, logger }) => {
				const out = fileURLToPath(dir);
				const hash = createHash('sha256');
				const precache: string[] = [];
				let bytes = 0;
				for (const file of walk(out).sort()) {
					const path = relative(out, file).split(sep).join('/');
					const size = statSync(file).size;
					if (SKIP.some((pattern) => pattern.test(path)) || size > PRECACHE_LIMIT) continue;
					precache.push(path);
					bytes += size;
					hash.update(path).update(readFileSync(file));
				}
				const template = readFileSync(join(root, 'src/integrations/sw-template.js'), 'utf8');
				const source = template
					.replace('__VERSION__', () => hash.digest('hex').slice(0, 12))
					.replace('__BASE__', () => base)
					.replace('__PRECACHE__', () => JSON.stringify(precache));
				writeFileSync(join(out, 'sw.js'), source);
				logger.info(`sw.js precaches ${precache.length} files (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
			},
		},
	};
}
