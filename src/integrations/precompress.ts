import type { AstroIntegration } from 'astro';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

export const PRECOMPRESSED_DIR = '.cache/precompressed';

/**
 * Gzips large WebAssembly files from `node_modules` into .cache/precompressed, to be served under
 * vendor/ (see vendorAssets in astro.config.ts) and inflated in the browser with
 * DecompressionStream (see ~/lib/fetch-gz). Static hosts such as GitHub Pages don't reliably
 * compress .wasm, and these files shrink to a quarter: pandoc's 62 MB becomes 17 MB. Each entry
 * maps an output name (`pandoc.wasm.gz`) to its source; a file is only recompressed when its
 * source changes.
 */
export function precompress(entries: Record<string, string>): AstroIntegration {
	return {
		name: 'tooli:precompress',
		hooks: {
			'astro:config:setup': async ({ config, logger }) => {
				const root = fileURLToPath(config.root);
				for (const [name, from] of Object.entries(entries)) {
					const source = resolve(root, from);
					const target = join(root, PRECOMPRESSED_DIR, name);
					const stamp = `${target}.source`;
					if (!existsSync(source)) {
						logger.warn(`${from} not found; ${name} will be missing`);
						continue;
					}
					const { size, mtimeMs } = statSync(source);
					const id = `${from} ${size} ${mtimeMs}`;
					if (existsSync(target) && existsSync(stamp) && readFileSync(stamp, 'utf8') === id) continue;
					logger.info(`compressing ${from}`);
					mkdirSync(dirname(target), { recursive: true });
					await pipeline(createReadStream(source), createGzip({ level: 6 }), createWriteStream(target));
					writeFileSync(stamp, id);
				}
			},
		},
	};
}
