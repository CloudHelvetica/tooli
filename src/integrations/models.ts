import type { AstroIntegration } from 'astro';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { download } from './download';
import { buildOnnx, readCheckpoint } from './esrgan';
import { quantizeWeights } from './onnx-proto';

/**
 * Machine-learning models that tools run in the browser, too large to keep in the repository.
 * They are downloaded once into .cache/models, checked against these checksums, and served under
 * vendor/models (see vendorAssets in astro.config.ts). The service worker caches them the first
 * time a tool uses them, not up front. If a download fails outside CI the site still builds, and
 * the tool says the model is missing.
 */
export const MODELS: Record<
	string,
	{ url: string; sha256: string; convert?: (bytes: Uint8Array) => Promise<Uint8Array> }
> = {
	// Background Remover: IS-Net "general use" (DIS, Apache-2.0) as rembg publishes it, 1024 × 1024
	// input. Its 178 MB of float weights are stored as int8 (see onnx-proto.ts): 47 MB, and its
	// masks stay within a few levels of 255 of the original's.
	'isnet-general-use-int8.onnx': {
		url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
		sha256: '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a',
		convert: async (bytes) => quantizeWeights(bytes),
	},
	// Image Upscaler: Real-ESRGAN's realesr-general-x4v3 (BSD-3-Clause), 4.9 MB. Published only as
	// PyTorch weights, so the build converts it to ONNX (see esrgan.ts) next to the download.
	'realesr-general-x4v3.onnx': {
		url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth',
		sha256: '8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292',
		convert: async (bytes) => buildOnnx(await readCheckpoint(bytes)),
	},
};

export const MODELS_DIR = '.cache/models';
const SOURCES_DIR = '.cache/model-sources';

export function models(): AstroIntegration {
	return {
		name: 'tooli:models',
		hooks: {
			'astro:config:setup': async ({ config, logger }) => {
				const dir = resolve(fileURLToPath(config.root), MODELS_DIR);
				for (const [name, source] of Object.entries(MODELS)) {
					try {
						if (source.convert) {
							// The original download (checked) is cached outside the served folder.
							const original = resolve(fileURLToPath(config.root), SOURCES_DIR, source.url.split('/').pop()!);
							await download(source.url, source.sha256, original, (message) => logger.info(message));
							const target = join(dir, name);
							mkdirSync(dir, { recursive: true });
							if (!existsSync(target))
								writeFileSync(target, await source.convert(new Uint8Array(readFileSync(original))));
							continue;
						}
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
