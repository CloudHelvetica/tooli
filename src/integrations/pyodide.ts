import type { AstroIntegration } from 'astro';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { sha256 } from './download';

/**
 * Python packages for the Python notebook (src/tools/python). Pyodide's core (Python 3.14 in
 * WebAssembly, ~13 MB) comes from the `pyodide` npm package; its packages, such as numpy and
 * pandas, are only published in the release archive on GitHub (337 MB). This downloads that
 * archive once, checks it, extracts the wheels the notebook offers plus their dependencies,
 * checks each against Pyodide's lock file, and keeps them in .cache/pyodide (served under
 * vendor/pyodide, see astro.config.ts). If the download fails outside CI, the site still builds
 * and the notebook runs plain Python only.
 */

const VERSION = '314.0.8';
const RELEASE = {
	url: `https://github.com/pyodide/pyodide/releases/download/${VERSION}/pyodide-${VERSION}.tar.bz2`,
	sha256: 'ce4ac9b450c22b1cee278ddda7c12ee5b83acb1f967d0675fff189be6739e574',
};

/** The packages the notebook loads on demand, with everything they depend on. */
export const PYTHON_PACKAGES = ['numpy', 'pandas', 'matplotlib', 'python-calamine'];

export const PYODIDE_DIR = '.cache/pyodide';
const LOCK = 'node_modules/pyodide/pyodide-lock.json';

interface LockPackage {
	name: string;
	file_name: string;
	sha256: string;
	depends: string[];
}

/** Every package `names` need, by lock-file name. */
export function closure(packages: Record<string, LockPackage>, names: string[]): LockPackage[] {
	const seen = new Map<string, LockPackage>();
	const visit = (name: string) => {
		const key = name.toLowerCase();
		if (seen.has(key)) return;
		const entry = packages[key];
		if (!entry) throw new Error(`Pyodide has no package called ${name}`);
		seen.set(key, entry);
		entry.depends.forEach(visit);
	};
	names.forEach(visit);
	return [...seen.values()];
}

async function fileHash(path: string): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(createReadStream(path), hash);
	return hash.digest('hex');
}

const isComplete = (dir: string, wheels: LockPackage[]) =>
	wheels.every(
		(w) => existsSync(join(dir, w.file_name)) && sha256(readFileSync(join(dir, w.file_name))) === w.sha256,
	);

export function pyodidePackages(): AstroIntegration {
	return {
		name: 'tooli:pyodide',
		hooks: {
			'astro:config:setup': async ({ config, logger }) => {
				const root = fileURLToPath(config.root);
				const lock = JSON.parse(readFileSync(resolve(root, LOCK), 'utf8'));
				const version = JSON.parse(
					readFileSync(resolve(root, 'node_modules/pyodide/package.json'), 'utf8'),
				).version;
				if (version !== VERSION)
					throw new Error(
						`pyodide is ${version} in node_modules but ${VERSION} in src/integrations/pyodide.ts`,
					);
				const wheels = closure(lock.packages, PYTHON_PACKAGES);
				const dir = resolve(root, PYODIDE_DIR);
				if (isComplete(dir, wheels)) return;
				try {
					const archive = resolve(root, '.cache/pyodide-release.tar.bz2');
					mkdirSync(dir, { recursive: true });
					if (!existsSync(archive) || (await fileHash(archive)) !== RELEASE.sha256) {
						logger.info(`downloading ${RELEASE.url} (337 MB, once)`);
						const response = await fetch(RELEASE.url, { signal: AbortSignal.timeout(20 * 60_000) });
						if (!response.ok || !response.body) throw new Error(`${RELEASE.url}: HTTP ${response.status}`);
						const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
						await pipeline(body, createWriteStream(archive));
						const actual = await fileHash(archive);
						if (actual !== RELEASE.sha256)
							throw new Error(`${RELEASE.url}: checksum ${actual} does not match ${RELEASE.sha256}`);
					}
					const scratch = resolve(root, '.cache/pyodide-extract');
					rmSync(scratch, { recursive: true, force: true });
					mkdirSync(scratch, { recursive: true });
					execFileSync('tar', [
						'-xjf',
						archive,
						'-C',
						scratch,
						...wheels.map((w) => `pyodide/${w.file_name}`),
					]);
					for (const wheel of wheels) {
						const from = join(scratch, 'pyodide', wheel.file_name);
						if (sha256(readFileSync(from)) !== wheel.sha256)
							throw new Error(`${wheel.file_name}: checksum mismatch`);
						renameSync(from, join(dir, wheel.file_name));
					}
					rmSync(scratch, { recursive: true, force: true });
					rmSync(archive, { force: true });
					logger.info(`extracted ${wheels.length} Python packages`);
				} catch (error) {
					if (process.env.CI) throw error;
					logger.warn(
						`Python packages will be unavailable: ${error instanceof Error ? error.message : error}`,
					);
				}
			},
		},
	};
}
