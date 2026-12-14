/**
 * Bundle the library and the CLI with esbuild, then emit type declarations with tsc.
 * The site's logic modules (../src) and their small dependencies are bundled in, so the
 * package depends only on the MCP SDK, zod and pdfjs-dist at run time. pdfjs-dist stays
 * external: it loads its worker, character maps and fonts from its own package folder.
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

await build({
	absWorkingDir: root,
	entryPoints: { index: 'src/index.ts', cli: 'src/cli.ts' },
	outdir: 'dist',
	bundle: true,
	splitting: true,
	format: 'esm',
	platform: 'node',
	target: 'node22',
	external: ['@modelcontextprotocol/sdk', 'zod', 'pdfjs-dist'],
	chunkNames: 'chunks/[name]-[hash]',
	// Some bundled CommonJS dependencies (yaml) call require() for Node built-ins.
	banner: {
		js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
	},
	logLevel: 'warning',
});

// Declarations: tsc writes the whole program (including ../src) to a scratch folder; only
// this package's own files are kept, and they must not point back into ../src.
const types = join(dist, '.types');
execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'], {
	cwd: root,
	stdio: 'inherit',
});
const own = join(types, 'mcp/src');
for (const file of readdirSync(own)) {
	if (!file.endsWith('.d.ts')) continue;
	const text = readFileSync(join(own, file), 'utf8');
	const leak = /from ['"](~\/|\.\.\/)[^'"]*['"]|import\(['"](~\/|\.\.\/)/.exec(text);
	if (leak) throw new Error(`${file} refers to a file outside the package: ${leak[0]}`);
	cpSync(join(own, file), join(dist, file));
}
rmSync(types, { recursive: true, force: true });
console.log(`Built ${readdirSync(dist).join(', ')}`);
