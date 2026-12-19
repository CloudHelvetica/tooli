import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync, zstdDecompressSync } from 'node:zlib';
import xz from 'xz-decompress';
import { S_IFCHR, S_IFDIR, S_IFLNK, S_IFREG, readCpio, writeCpio, type CpioEntry } from '../lib/cpio';
import { Squashfs } from '../lib/squashfs';
import { readTar } from '../lib/tar';
import { download, sha256 } from './download';

/**
 * Builds the Linux sandbox's boot image (src/tools/linux-sandbox): Alpine Linux's 32-bit
 * kernel and a RAM-disk made of Alpine's minimal root filesystem plus our scripts from
 * src/tools/linux-sandbox/guest. Downloads come from Alpine's release mirror and are checked
 * against the checksums below, then cached in .cache/linux-image, so this runs once.
 *
 * The page reads where the files are from the `virtual:tooli/linux-image` module. If the
 * download fails outside CI, the site still builds and the page says the image is missing.
 */

const ALPINE_VERSION = '3.25.0';
export const ALPINE_MIRROR = 'https://dl-cdn.alpinelinux.org/alpine';
export const ALPINE_BRANCH = 'v3.25';
const ALPINE = `${ALPINE_MIRROR}/${ALPINE_BRANCH}/releases/x86`;
const SOURCES = {
	rootfs: {
		url: `${ALPINE}/alpine-minirootfs-${ALPINE_VERSION}-x86.tar.gz`,
		sha256: '61ac1cc5ade20a8ffdfd7d021924448b9967498e00e1912eed1106ed8aeaa030',
	},
	kernel: {
		url: `${ALPINE}/netboot-${ALPINE_VERSION}/vmlinuz-lts`,
		sha256: '19d150cc506d68064c9bc92bcd40c7a882075e2c286b166ce15a350812837911',
	},
	// Only for the virtio console driver, which the kernel has as modules.
	kernelInitramfs: {
		url: `${ALPINE}/netboot-${ALPINE_VERSION}/initramfs-lts`,
		sha256: '0a781f25764a8648d2921bfa387adff70828c6db029f3bfad7ba5650bca007ff',
	},
	// Every module of the kernel (a SquashFS image, 251 MB), for the desktop's drivers.
	modloop: {
		url: `${ALPINE}/netboot-${ALPINE_VERSION}/modloop-lts`,
		sha256: '59d91782a1ddcec220b0f74f31d408141dee3c71ad40a3cc88bb0fb1ffc5b745',
	},
};
const KERNEL_VERSION = '7.3.7-1-lts';
const MODULES = [
	'virtio_ring',
	'virtio',
	'virtio_pci_legacy_dev',
	'virtio_pci_modern_dev',
	'virtio_pci',
	'virtio_console',
];

/**
 * Drivers for the sandbox's `desktop` (guest/desktop): the keyboard and mouse as input devices
 * for X, and the emulated graphics card (Bochs VBE) for its modesetting driver. Taken from the
 * modloop with what they depend on; ones the kernel has built in are simply not there.
 */
const DESKTOP_MODULES = ['serio', 'i8042', 'libps2', 'atkbd', 'psmouse', 'evdev', 'bochs'];

/** Files from src/tools/linux-sandbox/guest and where they go in the image. */
const GUEST_FILES: [from: string, to: string, mode: number][] = [
	['inittab', 'etc/inittab', 0o644],
	['hostname', 'etc/hostname', 0o644],
	['motd', 'etc/motd', 0o644],
	// Local repositories the page fills (see linux-packages.ts), instead of Alpine's mirrors.
	['repositories', 'etc/apk/repositories', 0o644],
	['boot', 'usr/lib/tooli/boot', 0o755],
	['shell', 'usr/lib/tooli/shell', 0o755],
	['agent', 'usr/lib/tooli/agent', 0o755],
	['enter', 'usr/lib/tooli/enter', 0o755],
	['get', 'usr/lib/tooli/get', 0o755],
	// Before /sbin/apk in PATH.
	['apk', 'usr/local/bin/apk', 0o755],
	['fetch', 'usr/local/bin/fetch', 0o755],
	['desktop', 'usr/local/bin/desktop', 0o755],
	['run', 'usr/local/bin/run', 0o755],
	['images', 'usr/local/bin/images', 0o755],
	['download', 'usr/local/bin/download', 0o755],
];

/** Bump when the way the image is put together changes, to rebuild cached images. */
const BUILDER_VERSION = 1;

export interface LinuxImage {
	/** Folder of the files, relative to the site's base, e.g. "vendor/linux/3f2a…/". */
	path: string;
	alpine: string;
	kernel: string;
	files: Record<'kernel' | 'initrd' | 'bios' | 'vgaBios' | 'wasm', { name: string; size: number }>;
}

const VIRTUAL_ID = 'virtual:tooli/linux-image';

/** Alpine's root filesystem as cpio entries, with our files added and parent folders made. */
function initrdEntries(
	rootfs: Uint8Array,
	modules: Map<string, Uint8Array>,
	desktop: { name: string; data: Uint8Array }[],
	guestDir: string,
): CpioEntry[] {
	const replaced = new Set(GUEST_FILES.map(([, to]) => to));
	const entries: CpioEntry[] = [];
	const folders = new Set<string>();
	const files = new Map<string, { mode: number; data: Uint8Array }>();
	const folder = (path: string) => {
		if (!path || folders.has(path)) return;
		folder(dirname(path) === '.' ? '' : dirname(path));
		folders.add(path);
		entries.push({ name: path, mode: S_IFDIR | 0o755 });
	};

	for (const entry of readTar(rootfs)) {
		if (!entry.name || replaced.has(entry.name)) continue;
		if (entry.type === 'directory') {
			folders.add(entry.name);
			entries.push({ name: entry.name, mode: S_IFDIR | entry.mode });
		} else if (entry.type === 'file') {
			files.set(entry.name, { mode: entry.mode, data: entry.data });
			entries.push({ name: entry.name, mode: S_IFREG | entry.mode, data: entry.data });
		} else if (entry.type === 'symlink') {
			entries.push({
				name: entry.name,
				mode: S_IFLNK | 0o777,
				data: new TextEncoder().encode(entry.linkname),
			});
		} else if (entry.type === 'hardlink') {
			const target = files.get(entry.linkname.replace(/^\.\//, ''));
			if (target) entries.push({ name: entry.name, mode: S_IFREG | target.mode, data: target.data });
		}
	}

	folder('dev');
	entries.push({ name: 'dev/console', mode: S_IFCHR | 0o600, major: 5, minor: 1 });
	// The kernel runs /init; busybox picks its init applet from that name.
	entries.push({ name: 'init', mode: S_IFLNK | 0o777, data: new TextEncoder().encode('/sbin/init') });
	for (const [from, to, mode] of GUEST_FILES) {
		folder(dirname(to));
		entries.push({ name: to, mode: S_IFREG | mode, data: readFileSync(join(guestDir, from)) });
	}
	folder('lib/modules/tooli');
	for (const name of MODULES) {
		const data = modules.get(name);
		if (!data) throw new Error(`Kernel module ${name}.ko not found in Alpine's initramfs`);
		entries.push({ name: `lib/modules/tooli/${name}.ko`, mode: S_IFREG | 0o644, data });
	}
	// Loaded in this order by guest/desktop.
	folder('lib/modules/tooli/desktop');
	desktop.forEach(({ name, data }, i) => {
		const file = `${String(i).padStart(2, '0')}-${name}.ko`;
		entries.push({ name: `lib/modules/tooli/desktop/${file}`, mode: S_IFREG | 0o644, data });
	});
	return entries;
}

const unxz = async (data: Uint8Array) =>
	new Uint8Array(
		await new Response(
			new xz.XzReadableStream(new Blob([data as Uint8Array<ArrayBuffer>]).stream()),
		).arrayBuffer(),
	);

/** The kernel module's name from its path: "kernel/drivers/input/evdev.ko.gz" → "evdev". */
const moduleName = (path: string) =>
	path
		.split('/')
		.pop()!
		.replace(/\.ko(\.(gz|xz|zst))?$/, '')
		.replace(/-/g, '_');

/**
 * `names` and the modules they depend on, from the modloop, in an order they can be loaded
 * (dependencies first), uncompressed.
 */
export async function desktopModules(
	modloop: Uint8Array,
	names: string[],
	log: (message: string) => void,
): Promise<{ name: string; data: Uint8Array }[]> {
	const fs = new Squashfs(modloop, { xz: unxz });
	const all = await fs.entries();
	const depFile = all.find((entry) => entry.path.endsWith(`/${KERNEL_VERSION}/modules.dep`));
	if (!depFile) throw new Error(`modules.dep for ${KERNEL_VERSION} not found in the modloop`);
	const base = depFile.path.slice(0, -'modules.dep'.length);
	const deps = new Map<string, { path: string; deps: string[] }>();
	for (const line of new TextDecoder().decode(await fs.read(depFile.path)).split('\n')) {
		const [path, rest] = line.split(':');
		if (!path || rest === undefined) continue;
		deps.set(moduleName(path), { path, deps: rest.trim().split(/\s+/).filter(Boolean).map(moduleName) });
	}
	const order: string[] = [];
	const visit = (name: string) => {
		if (order.includes(name)) return;
		for (const dep of deps.get(name)?.deps ?? []) visit(dep);
		order.push(name);
	};
	const builtIn = names.filter((name) => !deps.has(name));
	if (builtIn.length) log(`built into the kernel (or absent): ${builtIn.join(', ')}`);
	for (const name of names) if (deps.has(name)) visit(name);
	const out: { name: string; data: Uint8Array }[] = [];
	for (const name of order) {
		const path = base + deps.get(name)!.path;
		let data = await fs.read(path);
		if (path.endsWith('.gz')) data = gunzipSync(data);
		else if (path.endsWith('.zst')) data = zstdDecompressSync(data);
		else if (path.endsWith('.xz')) data = await unxz(data);
		out.push({ name, data });
	}
	log(`desktop drivers: ${order.join(' ')}`);
	return out;
}

async function build(root: string, log: (message: string) => void): Promise<LinuxImage> {
	const cache = join(root, '.cache/linux-image');
	const guestDir = join(root, 'src/tools/linux-sandbox/guest');
	const biosDir = join(root, 'src/tools/linux-sandbox/bios');
	const wasm = join(root, 'node_modules/v86/build/v86.wasm');

	const key = createHash('sha256');
	key.update(JSON.stringify({ BUILDER_VERSION, SOURCES, MODULES, DESKTOP_MODULES, GUEST_FILES }));
	for (const [from] of GUEST_FILES) key.update(readFileSync(join(guestDir, from)));
	for (const file of ['seabios.bin', 'vgabios.bin']) key.update(readFileSync(join(biosDir, file)));
	key.update(readFileSync(wasm));
	const id = key.digest('hex').slice(0, 12);
	const out = join(cache, 'out', id);
	const manifest = join(out, 'image.json');

	if (!existsSync(manifest)) {
		const files = Object.fromEntries(
			Object.entries(SOURCES).map(([name, source]) => [
				name,
				join(cache, 'downloads', source.url.split('/').pop()!),
			]),
		) as Record<keyof typeof SOURCES, string>;
		for (const [name, source] of Object.entries(SOURCES)) {
			await download(source.url, source.sha256, files[name as keyof typeof SOURCES], log);
		}

		log('building the Linux sandbox image');
		const modules = new Map<string, Uint8Array>();
		for (const entry of readCpio(gunzipSync(readFileSync(files.kernelInitramfs)))) {
			const match = /\/([^/]+)\.ko$/.exec(entry.name);
			if (match && MODULES.includes(match[1]!)) modules.set(match[1]!, entry.data);
		}
		const desktop = await desktopModules(readFileSync(files.modloop), DESKTOP_MODULES, log);
		const cpio = writeCpio(initrdEntries(gunzipSync(readFileSync(files.rootfs)), modules, desktop, guestDir));

		rmSync(join(cache, 'out'), { recursive: true, force: true });
		mkdirSync(out, { recursive: true });
		writeFileSync(join(out, 'initrd.img'), gzipSync(cpio, { level: 9 }));
		copyFileSync(files.kernel, join(out, 'vmlinuz'));
		copyFileSync(join(biosDir, 'seabios.bin'), join(out, 'seabios.bin'));
		copyFileSync(join(biosDir, 'vgabios.bin'), join(out, 'vgabios.bin'));
		copyFileSync(wasm, join(out, 'v86.wasm'));
		const entry = (name: string) => ({ name, size: statSync(join(out, name)).size });
		const image: LinuxImage = {
			path: `vendor/linux/${id}/`,
			alpine: ALPINE_VERSION,
			kernel: KERNEL_VERSION,
			files: {
				kernel: entry('vmlinuz'),
				initrd: entry('initrd.img'),
				bios: entry('seabios.bin'),
				vgaBios: entry('vgabios.bin'),
				wasm: entry('v86.wasm'),
			},
		};
		writeFileSync(manifest, JSON.stringify(image, null, '\t'));
	}
	return JSON.parse(readFileSync(manifest, 'utf8')) as LinuxImage;
}

/** Folder that holds the built image, for serving it under vendor/linux. */
export const LINUX_IMAGE_DIR = '.cache/linux-image/out';

export function linuxImage(): AstroIntegration {
	return {
		name: 'tooli:linux-image',
		hooks: {
			'astro:config:setup': async ({ config, updateConfig, logger }) => {
				const root = fileURLToPath(config.root);
				let image: LinuxImage | null = null;
				try {
					image = await build(root, (message) => logger.info(message));
				} catch (error) {
					if (process.env.CI) throw error;
					logger.warn(
						`The Linux sandbox will be unavailable: ${error instanceof Error ? error.message : error}`,
					);
				}
				// Keep only the current build, so the site doesn't ship stale copies.
				const outDir = resolve(root, LINUX_IMAGE_DIR);
				if (existsSync(outDir) && image) {
					const current = image.path.split('/')[2];
					for (const name of readdirSync(outDir)) {
						if (name !== current) rmSync(join(outDir, name), { recursive: true, force: true });
					}
				}
				updateConfig({
					vite: {
						plugins: [
							{
								name: 'tooli:linux-image',
								resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
								load: (id) =>
									id === `\0${VIRTUAL_ID}` ? `export default ${JSON.stringify(image)};` : undefined,
							},
						],
					},
				});
			},
		},
	};
}
