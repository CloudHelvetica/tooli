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
		// Booting the image happens in beforeAll; Vitest's default 10 s hook limit is about what
		// a boot takes on a CI runner, so give hooks the same limit as tests.
		hookTimeout: 300_000,
	},
});
