import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type OfflineManifest, type Pack, PACKS, packFor } from '../lib/offline-packs';

/** Files above this size are cached the first time they are used rather than up front. */
const PRECACHE_LIMIT = 1.5 * 1024 * 1024;

/** Never cached. */
const SKIP = [/^sw\.js$/, /^offline\.json$/, /^sitemap.*\.xml$/, /^robots\.txt$/, /\.map$/];
/** Cached on first use or from the "Use offline" page, rather than up front. */
const ON_DEMAND = /^vendor\//;
const MANIFEST = 'offline.json';

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

/**
 * Writes `sw.js` into the build: a service worker that caches every page and small asset of this
 * version so the site works offline, and receives files shared to the installed app. Large files
 * (vendor/ and big chunks) are cached when first used, or from the "Use offline" page, in a cache
 * that outlives deploys; `offline.json` lists them by pack with their sizes and hashes.
 * Its version is a hash of every file, so any change to the site updates it.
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
				const version = createHash('sha256');
				const precache: string[] = [];
				const assets: Record<string, string> = {};
				const packs = new Map<string, Pack>(
					PACKS.map(({ id, label, detail }) => [id, { id, label, detail, bytes: 0, files: [] }]),
				);
				let bytes = 0;
				for (const file of walk(out).sort()) {
					const path = relative(out, file).split(sep).join('/');
					if (SKIP.some((pattern) => pattern.test(path))) continue;
					const size = statSync(file).size;
					const content = readFileSync(file);
					version.update(path).update(content);
					if (ON_DEMAND.test(path) || size > PRECACHE_LIMIT) {
						const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
						assets[path] = hash;
						const pack = packs.get(packFor(path).id)!;
						pack.files.push([path, size, hash]);
						pack.bytes += size;
					} else {
						precache.push(path);
						bytes += size;
					}
				}
				const id = version.digest('hex').slice(0, 12);
				const manifest: OfflineManifest = {
					version: id,
					core: { files: precache.length, bytes },
					packs: [...packs.values()].filter((pack) => pack.files.length),
				};
				writeFileSync(join(out, MANIFEST), JSON.stringify(manifest));
				precache.push(MANIFEST);
				const template = readFileSync(join(root, 'src/integrations/sw-template.js'), 'utf8');
				const source = template
					.replace('__VERSION__', () => id)
					.replace('__BASE__', () => base)
					.replace('__PRECACHE__', () => JSON.stringify(precache))
					.replace('__ASSETS__', () => JSON.stringify(assets));
				writeFileSync(join(out, 'sw.js'), source);
				const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
				const optional = manifest.packs.reduce((sum, pack) => sum + pack.bytes, 0);
				logger.info(
					`sw.js precaches ${precache.length} files (${mb(bytes)}); ${Object.keys(assets).length} more (${mb(optional)}) on demand`,
				);
			},
		},
	};
}
