import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// The library wraps the site's own logic modules; `~` is the site's src folder.
		alias: { '~': fileURLToPath(new URL('../src', import.meta.url)) },
	},
	test: {
		include: ['test/**/*.test.ts'],
		// The end-to-end test builds the server first.
		testTimeout: 30_000,
		hookTimeout: 120_000,
	},
});
