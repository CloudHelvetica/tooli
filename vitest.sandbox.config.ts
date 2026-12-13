import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * Boots the Linux sandbox's real image in v86 under Node and exercises the file channel, `run`
 * and `download` (`npm run test:sandbox`). Needs the image built first (`npm run build`).
 */
export default defineConfig({
	resolve: {
		alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) },
	},
	test: {
		include: ['src/**/*.e2e.ts'],
		testTimeout: 300_000,
	},
});
