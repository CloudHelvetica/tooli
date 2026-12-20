import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { readTar } from '../lib/tar';
import { ALPINE_BRANCH, ALPINE_MIRROR } from './linux-image';

/**
 * Alpine packages for the Linux sandbox's `apk add`, served by Tooli because the sandbox has no
 * network and Alpine's mirrors don't allow other sites to read them from a browser. The build
 * downloads Alpine's current package indexes and the packages in PACKAGES with everything they
 * depend on, and serves them under vendor/linux-packages/<id>/ as two local repositories, in
 * the layout apk expects. The guest's `apk` wrapper (src/tools/linux-sandbox/guest/apk) asks the
 * page for the files it needs; apk then checks Alpine's signatures on the indexes and packages,
 * as it would online. The page learns which files exist from packages.json, written next to them.
 *
 * Alpine replaces package files when it updates them, so the indexes are downloaded on every
 * build (falling back to the last ones if the mirror is unreachable) and package files are kept
 * in .cache/linux-image/packages by name. If nothing can be downloaded outside CI, the site
 * still builds and `apk add` says packages are unavailable.
 */

/** What people are likely to want in a sandbox. Names Alpine doesn't have for x86 are skipped. */
export const PACKAGES = [
	// Shells and everyday commands
	'bash',
	'coreutils',
	'findutils',
	'diffutils',
	'grep',
	'sed',
	'gawk',
	'file',
	'less',
	'tree',
	'bc',
	'htop',
	'tmux',
	'ncurses',
	'fastfetch',
	'figlet',
	// Editors
	'nano',
	'vim',
	// Developer tools and languages
	'git',
	'make',
	'patch',
	'gcc',
	'musl-dev',
	'tcc',
	'tcc-libs-static',
	'strace',
	'python3',
	'nodejs',
	'lua5.4',
	'perl',
	'ruby',
	// The desktop (guest/desktop)
	'xorg-server',
	'xf86-input-evdev',
	'xf86-video-vesa',
	'xinit',
	'jwm',
	'xterm',
	'font-misc-misc',
	'font-cursor-misc',
	'font-dejavu',
	// Data and files
	'jq',
	'sqlite',
	'ripgrep',
	'fd',
	'openssl',
	'xz',
	'zstd',
	'zip',
	'unzip',
];

const REPOS = ['main', 'community'] as const;
const ARCH = 'x86';
const CACHE = '.cache/linux-image/packages';
export const LINUX_PACKAGES_DIR = `${CACHE}/out`;
const VIRTUAL_ID = 'virtual:tooli/linux-packages';

export interface IndexEntry {
	name: string;
	version: string;
	repo: string;
	/** Size of the .apk file. */
	size: number;
	depends: string[];
	provides: string[];
	installIf: string[];
	priority: number;
}

/** The page's view: where the files are and which packages were asked for. */
export interface LinuxPackages {
	/** Folder of the repositories, relative to the site's base, e.g. "vendor/linux-packages/3f2a…/". */
	path: string;
	/** PACKAGES that Alpine has, for the page to list. */
	available: string[];
	/** Total size of the files, in bytes. */
	size: number;
}

/** packages.json: every file the page may serve, by name. */
export type PackageFiles = Record<string, { repo: string; size: number }>;

export const fileName = (entry: Pick<IndexEntry, 'name' | 'version'>) => `${entry.name}-${entry.version}.apk`;

/** Parses the text of an APKINDEX: blank-line-separated records of "X:value" lines. */
export function parseIndex(text: string, repo: string): IndexEntry[] {
	const entries: IndexEntry[] = [];
	for (const record of text.split(/\n\s*\n/)) {
		const fields = new Map<string, string>();
		for (const line of record.split('\n')) {
			if (line[1] === ':') fields.set(line[0]!, line.slice(2));
		}
		const name = fields.get('P');
		const version = fields.get('V');
		if (!name || !version) continue;
		const words = (key: string) => (fields.get(key) ?? '').split(' ').filter(Boolean);
		entries.push({
			name,
			version,
			repo,
			size: Number(fields.get('S') ?? 0),
			depends: words('D'),
			provides: words('p'),
			installIf: words('i'),
			priority: Number(fields.get('k') ?? 0),
		});
	}
	return entries;
}

/** The text of APKINDEX inside an APKINDEX.tar.gz (a signature archive, then the index archive). */
export function readIndexArchive(gz: Uint8Array): string {
	for (const entry of readTar(gunzipSync(gz))) {
		if (entry.name === 'APKINDEX') return new TextDecoder().decode(entry.data);
	}
	throw new Error('APKINDEX.tar.gz has no APKINDEX');
}

/** "so:libc.musl-x86.so.1", "python3>=3.12", "!foo" → the name it refers to (undefined for conflicts). */
function depName(dep: string): string | undefined {
	if (dep.startsWith('!')) return undefined;
	return /^[^<>=~]+/.exec(dep)?.[0];
}

/**
 * Every package `roots` need, following dependencies, plus packages apk installs by itself
 * when their install_if conditions are met (e.g. bash completions for git once both are in).
 * Virtual names resolve the way apk prefers: a package of that name, else the provider with
 * the highest priority. Roots with no package are returned in `missing`.
 */
export function resolvePackages(entries: IndexEntry[], roots: string[]) {
	const byName = new Map<string, IndexEntry>();
	const providers = new Map<string, IndexEntry[]>();
	for (const entry of entries) {
		// Indexes list a name once per repository; the first (main) wins, as in apk's order.
		if (!byName.has(entry.name)) byName.set(entry.name, entry);
		for (const provide of entry.provides) {
			const name = depName(provide)!;
			providers.set(name, [...(providers.get(name) ?? []), entry]);
		}
	}
	const find = (name: string) =>
		byName.get(name) ?? providers.get(name)?.toSorted((a, b) => b.priority - a.priority)[0];

	const chosen = new Map<string, IndexEntry>();
	const missing: string[] = [];
	const add = (entry: IndexEntry) => {
		const stack = [entry];
		while (stack.length) {
			const next = stack.pop()!;
			if (chosen.has(next.name)) continue;
			chosen.set(next.name, next);
			for (const dep of next.depends) {
				const name = depName(dep);
				const found = name && find(name);
				if (found && !chosen.has(found.name)) stack.push(found);
			}
		}
	};
	for (const root of roots) {
		const entry = find(root);
		if (entry) add(entry);
		else missing.push(root);
	}
	const provided = () => {
		const names = new Set<string>();
		for (const entry of chosen.values()) {
			names.add(entry.name);
			for (const provide of entry.provides) names.add(depName(provide)!);
		}
		return names;
	};
	for (let changed = true; changed;) {
		changed = false;
		const names = provided();
		for (const entry of byName.values()) {
			if (chosen.has(entry.name) || entry.installIf.length === 0) continue;
			if (entry.installIf.every((condition) => names.has(depName(condition) ?? ''))) {
				add(entry);
				changed = true;
			}
		}
	}
	return { packages: [...chosen.values()], missing };
}

async function fetchBytes(url: string): Promise<Uint8Array> {
	const response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

/** The packages in Alpine's minimal root filesystem, so `apk upgrade` works too. */
function baseWorld(root: string): string[] {
	const downloads = join(root, '.cache/linux-image/downloads');
	const rootfs = existsSync(downloads)
		? readdirSync(downloads).find((name) => name.includes('minirootfs'))
		: undefined;
	if (!rootfs) return [];
	for (const entry of readTar(gunzipSync(readFileSync(join(downloads, rootfs))))) {
		if (entry.name === 'etc/apk/world')
			return new TextDecoder().decode(entry.data).split(/\s+/).filter(Boolean);
	}
	return [];
}

async function build(root: string, log: (message: string) => void): Promise<LinuxPackages> {
	const cache = join(root, CACHE);
	const indexes: Record<string, Uint8Array> = {};
	for (const repo of REPOS) {
		const url = `${ALPINE_MIRROR}/${ALPINE_BRANCH}/${repo}/${ARCH}/APKINDEX.tar.gz`;
		const file = join(cache, 'indexes', `${repo}.tar.gz`);
		try {
			log(`downloading ${url}`);
			indexes[repo] = await fetchBytes(url);
			readIndexArchive(indexes[repo]!);
			mkdirSync(join(cache, 'indexes'), { recursive: true });
			writeFileSync(file, indexes[repo]!);
		} catch (error) {
			if (!existsSync(file)) throw error;
			log(`using the last ${repo} index: ${error instanceof Error ? error.message : error}`);
			indexes[repo] = readFileSync(file);
		}
	}
	const entries = REPOS.flatMap((repo) => parseIndex(readIndexArchive(indexes[repo]!), repo));
	const { packages, missing } = resolvePackages(entries, [...baseWorld(root), ...PACKAGES]);
	if (missing.length) log(`not in Alpine ${ALPINE_BRANCH} for ${ARCH}, skipped: ${missing.join(', ')}`);

	const files: PackageFiles = {};
	for (const entry of packages) {
		const name = fileName(entry);
		const file = join(cache, 'files', entry.repo, name);
		if (!existsSync(file) || statSync(file).size !== entry.size) {
			const data = await fetchBytes(`${ALPINE_MIRROR}/${ALPINE_BRANCH}/${entry.repo}/${ARCH}/${name}`);
			if (data.length !== entry.size)
				throw new Error(`${name}: ${data.length} bytes, but the index says ${entry.size}`);
			mkdirSync(join(cache, 'files', entry.repo), { recursive: true });
			writeFileSync(`${file}.part`, data);
			renameSync(`${file}.part`, file);
		}
		files[name] = { repo: entry.repo, size: entry.size };
	}

	const id = createHash('sha256')
		.update(JSON.stringify(files))
		.update(indexes.main!)
		.update(indexes.community!)
		.digest('hex')
		.slice(0, 12);
	const out = join(root, LINUX_PACKAGES_DIR);
	const target = join(out, id);
	if (!existsSync(join(target, 'packages.json'))) {
		rmSync(out, { recursive: true, force: true });
		for (const repo of REPOS) {
			mkdirSync(join(target, repo, ARCH), { recursive: true });
			writeFileSync(join(target, repo, ARCH, 'APKINDEX.tar.gz'), indexes[repo]!);
		}
		for (const [name, { repo }] of Object.entries(files)) {
			const from = join(cache, 'files', repo, name);
			const to = join(target, repo, ARCH, name);
			try {
				linkSync(from, to);
			} catch {
				copyFileSync(from, to);
			}
		}
		writeFileSync(join(target, 'packages.json'), JSON.stringify(files));
	}
	// Drop files the current indexes no longer name, so the cache doesn't grow forever.
	for (const repo of REPOS) {
		const dir = join(cache, 'files', repo);
		if (!existsSync(dir)) continue;
		for (const name of readdirSync(dir)) {
			if (files[name]?.repo !== repo) rmSync(join(dir, name), { force: true });
		}
	}

	const size = Object.values(files).reduce((sum, file) => sum + file.size, 0);
	const largest = packages
		.toSorted((a, b) => b.size - a.size)
		.slice(0, 12)
		.map((entry) => `${entry.name} ${Math.round(entry.size / 1e6)} MB`);
	log(
		`${Object.keys(files).length} Alpine packages for the Linux sandbox (${Math.round(size / 1e6)} MB); largest: ${largest.join(', ')}`,
	);
	return {
		path: `vendor/linux-packages/${id}/`,
		available: PACKAGES.filter((name) => !missing.includes(name)),
		size,
	};
}

export function linuxPackages(): AstroIntegration {
	return {
		name: 'tooli:linux-packages',
		hooks: {
			'astro:config:setup': async ({ config, updateConfig, logger }) => {
				const root = fileURLToPath(config.root);
				let packages: LinuxPackages | null = null;
				try {
					packages = await build(root, (message) => logger.info(message));
				} catch (error) {
					if (process.env.CI) throw error;
					logger.warn(
						`The Linux sandbox's apk will be unavailable: ${error instanceof Error ? error.message : error}`,
					);
					rmSync(resolve(root, LINUX_PACKAGES_DIR), { recursive: true, force: true });
				}
				updateConfig({
					vite: {
						plugins: [
							{
								name: 'tooli:linux-packages',
								resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
								load: (id) =>
									id === `\0${VIRTUAL_ID}` ? `export default ${JSON.stringify(packages)};` : undefined,
							},
						],
					},
				});
			},
		},
	};
}
