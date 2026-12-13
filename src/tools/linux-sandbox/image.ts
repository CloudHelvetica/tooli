/**
 * Container images for the Linux sandbox: reads a `docker save` archive (or an OCI image layout
 * packed as a tar), checks that it can run on the emulated 32-bit PC, and flattens its layers
 * into one tar of the final filesystem. Pure apart from DecompressionStream (Node and browsers).
 */
import { TAR_END, TarError, cleanPath, isTar, readTar, type TarEntry } from '~/lib/tar';

export class ImageError extends Error {}

export interface ImageConfig {
	/** A short name for the sandbox's `run` command, e.g. "alpine" or "python-3.12". */
	name: string;
	/** Image reference as tagged, e.g. "alpine:3.20", if the archive names one. */
	tag?: string;
	architecture: string;
	os: string;
	env: string[];
	entrypoint: string[];
	cmd: string[];
	workingDir: string;
	user: string;
}

export interface Image extends ImageConfig {
	/** Layer blobs, bottom first, as stored (possibly gzip-compressed). */
	layers: Uint8Array[];
}

interface Descriptor {
	mediaType?: string;
	digest: string;
	platform?: { architecture?: string; os?: string };
}

const decoder = new TextDecoder();

function json<T>(bytes: Uint8Array | undefined, what: string): T {
	if (!bytes) throw new ImageError(`The archive is missing its ${what}.`);
	try {
		return JSON.parse(decoder.decode(bytes)) as T;
	} catch {
		throw new ImageError(`The archive's ${what} isn't valid JSON.`);
	}
}

function blobPath(digest: string): string {
	const [algorithm, hex] = digest.split(':');
	if (!algorithm || !hex || !/^[a-z0-9]+$/.test(algorithm) || !/^[a-f0-9]+$/i.test(hex)) {
		throw new ImageError(`Unexpected digest "${digest}".`);
	}
	return `blobs/${algorithm}/${hex}`;
}

/** "docker.io/library/python:3.12-alpine" → "python-3.12-alpine"; safe as a file name and a shell word. */
export function imageName(tag: string | undefined): string {
	if (!tag) return 'image';
	const withoutRegistry = tag.replace(/^[^/]+\.[^/]+\//, '').replace(/^library\//, '');
	const name = withoutRegistry
		.replace(/:latest$/, '')
		.replace(/[^a-zA-Z0-9._-]+/g, '-')
		.replace(/^[-.]+|-+$/g, '')
		.toLowerCase()
		.slice(0, 64);
	return name || 'image';
}

export const ARCH_HELP =
	'The sandbox emulates a 32-bit x86 PC, so it runs linux/386 images only. Save one with: docker pull --platform linux/386 IMAGE && docker save IMAGE -o image.tar';

/** Reads the image's manifest and config. Layers stay as they are stored. */
export function readImage(archive: Uint8Array): Image {
	if (!isTar(archive)) throw new ImageError('This is not a docker save archive (it should be a .tar file).');
	const files = new Map<string, Uint8Array>();
	try {
		for (const entry of readTar(archive)) if (entry.type === 'file') files.set(entry.name, entry.data);
	} catch (error) {
		throw new ImageError(error instanceof TarError ? error.message : String(error));
	}

	let configBytes: Uint8Array | undefined;
	let layerPaths: string[];
	let tag: string | undefined;

	if (files.has('manifest.json')) {
		// `docker save`: [{ Config, RepoTags, Layers }] (one entry per image saved).
		const manifest = json<{ Config: string; RepoTags?: string[] | null; Layers: string[] }[]>(
			files.get('manifest.json'),
			'manifest.json',
		);
		const first = manifest[0];
		if (!first?.Config || !Array.isArray(first.Layers)) throw new ImageError('manifest.json lists no image.');
		configBytes = files.get(cleanPath(first.Config));
		layerPaths = first.Layers.map(cleanPath);
		tag = first.RepoTags?.[0];
	} else if (files.has('index.json')) {
		// OCI image layout: index → (image index →) manifest → config + layers.
		type Index = { manifests?: (Descriptor & { annotations?: Record<string, string> })[] };
		let index = json<Index>(files.get('index.json'), 'index.json');
		const annotations = index.manifests?.[0]?.annotations;
		tag = annotations?.['io.containerd.image.name'] ?? annotations?.['org.opencontainers.image.ref.name'];
		let manifest: { config?: Descriptor; layers?: Descriptor[] } | undefined;
		for (let depth = 0; depth < 4 && !manifest; depth++) {
			const descriptors = (index.manifests ?? []).filter((d) => files.has(blobPath(d.digest)));
			if (descriptors.length === 0) throw new ImageError('index.json points at no image in the archive.');
			const pick =
				descriptors.find((d) => d.platform?.architecture === '386' && d.platform.os === 'linux') ??
				descriptors.find((d) => d.platform?.architecture !== 'unknown') ??
				descriptors[0]!;
			const document = json<{ manifests?: Descriptor[]; config?: Descriptor; layers?: Descriptor[] }>(
				files.get(blobPath(pick.digest)),
				'image manifest',
			);
			if (document.manifests) index = document;
			else manifest = document;
		}
		if (!manifest?.config || !manifest.layers) throw new ImageError('The image manifest is incomplete.');
		configBytes = files.get(blobPath(manifest.config.digest));
		layerPaths = manifest.layers.map((layer) => blobPath(layer.digest));
	} else {
		throw new ImageError('This tar has no manifest.json or index.json, so it is not a docker save archive.');
	}

	const config = json<{
		architecture?: string;
		os?: string;
		config?: {
			Env?: string[] | null;
			Entrypoint?: string[] | null;
			Cmd?: string[] | null;
			WorkingDir?: string;
			User?: string;
		} | null;
	}>(configBytes, 'image config');
	const architecture = config.architecture ?? 'unknown';
	const os = config.os ?? 'linux';
	if (os !== 'linux') throw new ImageError(`This is a ${os} image; the sandbox runs Linux images only.`);
	if (architecture !== '386') {
		throw new ImageError(`This image is for ${architecture}. ${ARCH_HELP}`);
	}

	const layers = layerPaths.map((path) => {
		const layer = files.get(path);
		if (!layer) throw new ImageError(`The archive is missing layer ${path}.`);
		return layer;
	});

	return {
		name: imageName(tag),
		tag,
		architecture,
		os,
		env: config.config?.Env ?? [],
		entrypoint: config.config?.Entrypoint ?? [],
		cmd: config.config?.Cmd ?? [],
		workingDir: config.config?.WorkingDir || '/',
		user: config.config?.User ?? '',
		layers,
	};
}

/** Gunzips a layer if it is compressed. Zstandard layers aren't supported. */
export async function decompressLayer(layer: Uint8Array): Promise<Uint8Array> {
	if (layer[0] === 0x1f && layer[1] === 0x8b) {
		const stream = new Blob([layer as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	if (layer[0] === 0x28 && layer[1] === 0xb5 && layer[2] === 0x2f && layer[3] === 0xfd) {
		throw new ImageError(
			'This image uses zstd-compressed layers, which the sandbox cannot unpack. Save it with the classic Docker image store, or re-push it with gzip.',
		);
	}
	return layer;
}

export interface Flattened {
	/** The merged filesystem as tar pieces (views into the layers); concatenate to get the archive. */
	parts: Uint8Array[];
	size: number;
	files: number;
	/** Hard links dropped because a later layer deleted what they pointed to. */
	droppedLinks: number;
}

function isUnsafe(path: string): boolean {
	return path.startsWith('/') || path.split('/').includes('..');
}

/**
 * Merges layers the way Docker does: later layers win, `.wh.<name>` deletes <name> from the layers
 * below, and `.wh..wh..opq` empties a directory. Entries are copied byte for byte.
 */
export function flattenLayers(layers: Uint8Array[]): Flattened {
	const tree = new Map<string, { entry: TarEntry; layer: Uint8Array }>();
	const remove = (path: string, withSelf: boolean) => {
		if (withSelf) tree.delete(path);
		const prefix = path === '' ? '' : `${path}/`;
		for (const key of tree.keys()) if (key.startsWith(prefix) && key !== path) tree.delete(key);
	};

	for (const layer of layers) {
		let entries: TarEntry[];
		try {
			entries = [...readTar(layer)];
		} catch (error) {
			throw new ImageError(`A layer is not a valid tar: ${error instanceof Error ? error.message : error}`);
		}
		// Whiteouts apply to the layers below, so handle them before adding this layer's files.
		for (const entry of entries) {
			const slash = entry.name.lastIndexOf('/');
			const dir = slash < 0 ? '' : entry.name.slice(0, slash);
			const base = entry.name.slice(slash + 1);
			if (base === '.wh..wh..opq') remove(dir, false);
			else if (base.startsWith('.wh.')) remove(dir ? `${dir}/${base.slice(4)}` : base.slice(4), true);
		}
		for (const entry of entries) {
			const base = entry.name.slice(entry.name.lastIndexOf('/') + 1);
			if (!entry.name || base.startsWith('.wh.') || isUnsafe(entry.name)) continue;
			tree.delete(entry.name);
			tree.set(entry.name, { entry, layer });
		}
	}

	// Hard links go last, so the files they point to are already extracted.
	const parts: Uint8Array[] = [];
	const links: Uint8Array[] = [];
	let droppedLinks = 0;
	let files = 0;
	for (const { entry, layer } of tree.values()) {
		const bytes = layer.subarray(entry.start, entry.end);
		if (entry.type === 'hardlink') {
			if (tree.has(cleanPath(entry.linkname))) links.push(bytes);
			else droppedLinks++;
			continue;
		}
		parts.push(bytes);
		if (entry.type === 'file') files++;
	}
	parts.push(...links, TAR_END);
	return { parts, size: parts.reduce((sum, part) => sum + part.length, 0), files, droppedLinks };
}

/** Quotes a word for a POSIX shell. */
export function shellQuote(word: string): string {
	return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * The launcher script the sandbox's `run` command calls: Docker's rules for ENTRYPOINT and CMD
 * (arguments replace CMD), the image's environment and working directory, then chroot.
 */
export function launcher(image: ImageConfig): string {
	const env = [...image.env];
	const has = (key: string) => env.some((pair) => pair.startsWith(`${key}=`));
	if (!has('PATH')) env.push('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
	if (!has('HOME')) env.push('HOME=/root');
	env.push(`HOSTNAME=${image.name}`);
	const words = (list: string[]) => list.map(shellQuote).join(' ');
	const lines = [
		'#!/bin/sh',
		`# ${image.tag ?? image.name}: written by Tooli from the image's config.`,
		`[ $# -gt 0 ] || set -- ${words(image.cmd)}`,
		image.entrypoint.length ? `set -- ${words(image.entrypoint)} "$@"` : '',
		'[ $# -gt 0 ] || { echo "The image has no default command. Try: run NAME sh" >&2; exit 2; }',
		image.user && image.user !== 'root' && image.user !== '0'
			? `echo "(The image asks to run as user ${image.user.replace(/[^\w.:-]/g, '')}; the sandbox runs it as root.)" >&2`
			: '',
		`exec /usr/lib/tooli/enter ${shellQuote(image.name)} ${shellQuote(image.workingDir)} ${words(env)} "TERM=\${TERM:-xterm}" -- "$@"`,
		'',
	];
	return lines.filter((line, i) => line || i === lines.length - 1).join('\n');
}
