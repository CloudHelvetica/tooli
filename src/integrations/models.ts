import type { AstroIntegration } from 'astro';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { download } from './download';

/**
 * Machine-learning models that tools run in the browser, too large to keep in the repository.
 * They are downloaded once into .cache/models, checked against these checksums, and served under
 * vendor/models (see vendorAssets in astro.config.ts). The service worker caches them the first
 * time a tool uses them, not up front. If a download fails outside CI the site still builds, and
 * the tool says the model is missing.
 */
export const MODELS = {
	// Background Remover: rembg's "silueta", U²-Net (Apache-2.0) distilled to 43 MB.
	'silueta.onnx': {
		url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx',
		sha256: '75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb',
	},
};

export const MODELS_DIR = '.cache/models';

export function models(): AstroIntegration {
	return {
		name: 'tooli:models',
		hooks: {
			'astro:config:setup': async ({ config, logger }) => {
				const dir = resolve(fileURLToPath(config.root), MODELS_DIR);
				for (const [name, source] of Object.entries(MODELS)) {
					try {
						await download(source.url, source.sha256, join(dir, name), (message) => logger.info(message));
					} catch (error) {
						if (process.env.CI) throw error;
						logger.warn(`${name} will be unavailable: ${error instanceof Error ? error.message : error}`);
					}
				}
			},
		},
	};
}
