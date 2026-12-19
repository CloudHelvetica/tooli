import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Operating systems the Linux sandbox can boot with one click, beside Alpine (see
 * src/tools/linux-sandbox/disk.ts). Each is downloaded once into .cache/distros at build time,
 * checked, and served under vendor/distros. A distribution that publishes only MD5 sums is
 * checked against that until its SHA-256 is pinned here (the build logs it). If a download fails
 * outside CI, the site still builds without that preset.
 */
export interface DistroSource {
	id: string;
	title: string;
	description: string;
	file: string;
	/** Mirrors to try in order. */
	urls: string[];
	sha256?: string;
	/** The publisher's MD5 list for the file, used while `sha256` isn't pinned. */
	md5Url?: string;
	memoryMB: number;
	/** Where the sources are, for the GPL. */
	sources: string;
}

const TINYCORE = '16.x/x86/archive/16.1';

export const DISTROS: DistroSource[] = [
	{
		id: 'tinycore',
		title: 'Tiny Core Linux 16.1',
		description:
			'A small desktop with a dock, a file manager and a terminal; more apps install from its own repository only with a network, so it starts as it is.',
		file: 'TinyCore-16.1.iso',
		urls: [
			`https://distro.ibiblio.org/tinycorelinux/${TINYCORE}/TinyCore-16.1.iso`,
			`http://tinycorelinux.net/${TINYCORE}/TinyCore-16.1.iso`,
		],
		md5Url: `https://distro.ibiblio.org/tinycorelinux/${TINYCORE}/TinyCore-16.1.iso.md5.txt`,
		memoryMB: 256,
		sources: 'http://tinycorelinux.net/16.x/x86/release/src/',
	},
];

export interface Distro {
	id: string;
	title: string;
	description: string;
	/** Path relative to the site's base, e.g. "vendor/distros/TinyCore-16.1.iso". */
	path: string;
	file: string;
	size: number;
	memoryMB: number;
	sources: string;
}

export const DISTROS_DIR = '.cache/distros';
const VIRTUAL_ID = 'virtual:tooli/distros';

const hash = (algorithm: string, data: Uint8Array) => createHash(algorithm).update(data).digest('hex');

async function fetchBytes(url: string): Promise<Uint8Array> {
	const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

/** Downloads `source` unless it is cached, and checks it. */
async function fetchDistro(source: DistroSource, file: string, log: (message: string) => void) {
	if (existsSync(file)) {
		const data = readFileSync(file);
		if (!source.sha256 || hash('sha256', data) === source.sha256) return data;
	}
	let last: unknown;
	for (const url of source.urls) {
		try {
			log(`downloading ${url}`);
			const data = await fetchBytes(url);
			const sha256 = hash('sha256', data);
			if (source.sha256) {
				if (sha256 !== source.sha256) throw new Error(`${url}: checksum ${sha256} does not match`);
			} else if (source.md5Url) {
				const listed = new TextDecoder()
					.decode(await fetchBytes(source.md5Url))
					.trim()
					.split(/\s+/)[0];
				if (hash('md5', data) !== listed) throw new Error(`${url}: MD5 does not match ${source.md5Url}`);
				log(`${source.file} matches its MD5; pin sha256: '${sha256}' in src/integrations/distros.ts`);
			} else {
				throw new Error(`${source.id} has no checksum`);
			}
			mkdirSync(join(file, '..'), { recursive: true });
			writeFileSync(file, data);
			return data;
		} catch (error) {
			last = error;
		}
	}
	throw last;
}

export function distros(): AstroIntegration {
	return {
		name: 'tooli:distros',
		hooks: {
			'astro:config:setup': async ({ config, updateConfig, logger }) => {
				const root = fileURLToPath(config.root);
				const dir = resolve(root, DISTROS_DIR);
				const ready: Distro[] = [];
				for (const source of DISTROS) {
					try {
						const data = await fetchDistro(source, join(dir, source.file), (m) => logger.info(m));
						ready.push({
							id: source.id,
							title: source.title,
							description: source.description,
							path: `vendor/distros/${source.file}`,
							file: source.file,
							size: data.length,
							memoryMB: source.memoryMB,
							sources: source.sources,
						});
					} catch (error) {
						if (process.env.CI) throw error;
						logger.warn(
							`${source.title} will be unavailable: ${error instanceof Error ? error.message : error}`,
						);
					}
				}
				// Serve only the current files.
				if (existsSync(dir)) {
					const keep = new Set(ready.map((distro) => distro.file));
					for (const name of readdirSync(dir))
						if (!keep.has(name)) rmSync(join(dir, name), { recursive: true });
				}
				updateConfig({
					vite: {
						plugins: [
							{
								name: 'tooli:distros',
								resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
								load: (id) =>
									id === `\0${VIRTUAL_ID}` ? `export default ${JSON.stringify(ready)};` : undefined,
							},
						],
					},
				});
			},
		},
	};
}
