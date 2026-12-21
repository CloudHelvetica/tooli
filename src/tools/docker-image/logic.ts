/**
 * Understands container images saved as a tar (`docker save`, `podman save`, or an OCI layout):
 * which blobs are the config and the layers, what each layer changed, what the final filesystem
 * holds, and what is wasted or risky. Pure: file access is passed in.
 */
import type { TarItem } from '~/lib/tar-stream';

export class ImageError extends Error {}

export type Compression = 'none' | 'gzip' | 'zstd';

export interface ImagePlan {
	/** "docker" for `docker save` archives, "oci" for OCI layouts, "rootfs" for a bare filesystem tar. */
	kind: 'docker' | 'oci' | 'rootfs';
	tags: string[];
	/** Path of the config JSON inside the tar. */
	config?: string;
	/** Paths of the layer blobs inside the tar, bottom layer first. */
	layers: string[];
	/** Other images or platforms in the same file that are not shown. */
	others: string[];
}

type ReadText = (path: string) => Promise<string>;

function parseJson(text: string, what: string): any {
	try {
		return JSON.parse(text);
	} catch {
		throw new ImageError(`The image’s ${what} isn’t valid JSON, so the file is damaged.`);
	}
}

const blobPath = (digest: string) => `blobs/${String(digest).replace(':', '/')}`;

/** Work out where the config and layers are from the names of the files in the tar. */
export async function planImage(names: ReadonlySet<string>, readText: ReadText): Promise<ImagePlan> {
	if (names.has('manifest.json')) {
		const manifest = parseJson(await readText('manifest.json'), 'manifest.json');
		const images = Array.isArray(manifest) ? manifest : [];
		const first = images[0];
		if (!first || !Array.isArray(first.Layers)) throw new ImageError('manifest.json lists no image.');
		return {
			kind: 'docker',
			tags: Array.isArray(first.RepoTags) ? first.RepoTags.map(String) : [],
			config: typeof first.Config === 'string' ? first.Config : undefined,
			layers: first.Layers.map(String),
			others: images.slice(1).map((image: any) => (image.RepoTags ?? []).join(', ') || 'untagged image'),
		};
	}
	if (names.has('index.json')) {
		const index = parseJson(await readText('index.json'), 'index.json');
		let candidates: any[] = Array.isArray(index.manifests) ? index.manifests : [];
		let tags = candidates
			.map(
				(m) =>
					m.annotations?.['io.containerd.image.name'] ?? m.annotations?.['org.opencontainers.image.ref.name'],
			)
			.filter(Boolean)
			.map(String);
		let others: string[] = [];
		// An index can point at another index (one manifest per platform): follow it, at most a few levels.
		for (let depth = 0; depth < 4; depth++) {
			const real = candidates.filter(
				(m) => m.platform?.os !== 'unknown' && !m.annotations?.['vnd.docker.reference.type'],
			);
			const chosen = real[0] ?? candidates[0];
			if (!chosen?.digest) break;
			const describe = (m: any) =>
				m.platform
					? [m.platform.os, m.platform.architecture, m.platform.variant].filter(Boolean).join('/')
					: '';
			others = real.slice(1).map(describe).filter(Boolean);
			const path = blobPath(chosen.digest);
			if (!names.has(path)) throw new ImageError(`The image refers to ${path}, which is not in the file.`);
			const manifest = parseJson(await readText(path), 'manifest');
			if (Array.isArray(manifest.manifests)) {
				candidates = manifest.manifests;
				continue;
			}
			if (!Array.isArray(manifest.layers)) break;
			return {
				kind: 'oci',
				tags: [...new Set(tags)],
				config: manifest.config?.digest ? blobPath(manifest.config.digest) : undefined,
				layers: manifest.layers.map((layer: any) => blobPath(layer.digest)),
				others,
			};
		}
		throw new ImageError('This OCI layout has no image manifest that can be read.');
	}
	const top = new Set([...names].map((name) => name.split('/')[0]));
	if (['bin', 'etc', 'usr'].filter((dir) => top.has(dir)).length >= 2) {
		return { kind: 'rootfs', tags: [], layers: [''], others: [] };
	}
	throw new ImageError(
		'This tar isn’t a container image: it has no manifest.json or index.json. Make one with “docker save IMAGE -o image.tar”.',
	);
}

export function detectCompression(head: Uint8Array): Compression {
	if (head[0] === 0x1f && head[1] === 0x8b) return 'gzip';
	if (head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd) return 'zstd';
	return 'none';
}

// ---- Config -----------------------------------------------------------------------------------

export interface HistoryStep {
	/** The Dockerfile instruction, tidied up. */
	command: string;
	created: string;
	/** True for steps such as ENV or CMD that add no layer. */
	empty: boolean;
	comment: string;
}

export interface ImageConfig {
	architecture: string;
	os: string;
	created: string;
	user: string;
	workdir: string;
	entrypoint: string[];
	cmd: string[];
	env: [name: string, value: string][];
	ports: string[];
	volumes: string[];
	labels: [name: string, value: string][];
	history: HistoryStep[];
}

/** "/bin/sh -c #(nop)  CMD [...]" → "CMD [...]"; "/bin/sh -c apt-get…" → "RUN apt-get…". */
export function cleanCommand(createdBy: string): string {
	let text = createdBy.trim().replace(/\s*# buildkit$/, '');
	const nop = text.match(/^\/bin\/sh -c #\(nop\)\s+([\s\S]*)$/);
	if (nop) return nop[1]!.trim();
	text = text.replace(/^\|\d+\s+(\S+=\S*\s+)*/, '');
	if (text.startsWith('/bin/sh -c ')) return `RUN ${text.slice(11).trim()}`;
	const run = text.match(/^RUN \/bin\/sh -c ([\s\S]*)$/);
	if (run) return `RUN ${run[1]!.trim()}`;
	return text;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

export function parseConfig(text: string): ImageConfig {
	const json = parseJson(text, 'config');
	const config = json.config ?? json.container_config ?? {};
	return {
		architecture: [json.architecture, json.variant].filter(Boolean).join('/'),
		os: String(json.os ?? ''),
		created: String(json.created ?? ''),
		user: String(config.User ?? ''),
		workdir: String(config.WorkingDir ?? ''),
		entrypoint: strings(config.Entrypoint),
		cmd: strings(config.Cmd),
		env: strings(config.Env).map((pair) => {
			const equals = pair.indexOf('=');
			return equals < 0 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)];
		}),
		ports: Object.keys(config.ExposedPorts ?? {}),
		volumes: Object.keys(config.Volumes ?? {}),
		labels: Object.entries(config.Labels ?? {}).map(([k, v]) => [k, String(v)]),
		history: (Array.isArray(json.history) ? json.history : []).map((step: any) => ({
			command: cleanCommand(String(step.created_by ?? '')),
			created: String(step.created ?? ''),
			empty: !!step.empty_layer,
			comment: String(step.comment ?? ''),
		})),
	};
}

/** The instruction that made each layer: history steps that aren't empty, in order. */
export function layerCommands(config: ImageConfig | undefined, layerCount: number): string[] {
	const steps = (config?.history ?? []).filter((step) => !step.empty);
	// Some builders record fewer steps than layers (a base image imported whole): line up from the end.
	const shift = layerCount - steps.length;
	return Array.from({ length: layerCount }, (_, i) => steps[i - shift]?.command ?? '');
}

// ---- Layers -----------------------------------------------------------------------------------

export interface FinalFile {
	item: TarItem;
	/** The layer the surviving copy comes from. */
	layer: number;
}

export interface Change {
	path: string;
	kind: 'added' | 'changed' | 'removed';
	size: number;
	type: TarItem['type'];
}

export interface Wasted {
	path: string;
	/** Bytes shipped in the image that the final filesystem doesn't use. */
	size: number;
	layer: number;
	reason: 'replaced' | 'removed';
	/** The layer that replaced or removed it. */
	by: number;
}

export interface LayerStats {
	added: number;
	changed: number;
	removed: number;
	/** Total size of the files this layer carries. */
	bytes: number;
	changes: Change[];
}

export interface Analysis {
	layers: LayerStats[];
	final: Map<string, FinalFile>;
	wasted: Wasted[];
	wastedBytes: number;
	finalBytes: number;
}

const WHITEOUT = '.wh.';
const OPAQUE = '.wh..wh..opq';

/** Replay the layers bottom-up, as the container runtime does, and keep score. */
export function analyzeLayers(layers: readonly (readonly TarItem[])[]): Analysis {
	const final = new Map<string, FinalFile>();
	const wasted: Wasted[] = [];
	const stats: LayerStats[] = [];

	layers.forEach((items, index) => {
		const stat: LayerStats = { added: 0, changed: 0, removed: 0, bytes: 0, changes: [] };
		const remove = (path: string, childrenOnly: boolean) => {
			const prefix = `${path}/`;
			for (const [name, file] of final) {
				// Only what lower layers put there: this layer's own files survive its whiteouts.
				if (file.layer === index) continue;
				if ((!childrenOnly && name === path) || name.startsWith(prefix) || (childrenOnly && path === '')) {
					final.delete(name);
					if (file.item.type === 'file' && file.item.size) {
						wasted.push({
							path: name,
							size: file.item.size,
							layer: file.layer,
							reason: 'removed',
							by: index,
						});
					}
					if (name === path || file.item.type !== 'directory') {
						stat.removed++;
						stat.changes.push({ path: name, kind: 'removed', size: file.item.size, type: file.item.type });
					}
				}
			}
		};
		// Whiteouts hide what lower layers had, whatever order the entries come in.
		for (const item of items) {
			const slash = item.name.lastIndexOf('/');
			const base = item.name.slice(slash + 1);
			const dir = slash < 0 ? '' : item.name.slice(0, slash);
			if (base === OPAQUE) remove(dir, true);
			else if (base.startsWith(WHITEOUT)) remove(dir ? `${dir}/${base.slice(4)}` : base.slice(4), false);
		}
		for (const item of items) {
			const base = item.name.slice(item.name.lastIndexOf('/') + 1);
			if (base.startsWith(WHITEOUT) || !item.name) continue;
			const before = final.get(item.name);
			if (item.type === 'file') stat.bytes += item.size;
			if (item.type === 'directory') {
				// A directory entry over an existing directory only refreshes its metadata.
				if (!before) {
					stat.added++;
					stat.changes.push({ path: item.name, kind: 'added', size: 0, type: 'directory' });
				}
				if (!before || before.item.type !== 'directory') final.set(item.name, { item, layer: index });
				continue;
			}
			if (before && before.layer !== index) {
				stat.changed++;
				stat.changes.push({ path: item.name, kind: 'changed', size: item.size, type: item.type });
				if (before.item.type === 'file' && before.item.size) {
					wasted.push({
						path: item.name,
						size: before.item.size,
						layer: before.layer,
						reason: 'replaced',
						by: index,
					});
				}
			} else if (!before) {
				stat.added++;
				stat.changes.push({ path: item.name, kind: 'added', size: item.size, type: item.type });
			}
			final.set(item.name, { item, layer: index });
		}
		stats.push(stat);
	});

	let finalBytes = 0;
	for (const file of final.values()) if (file.item.type === 'file') finalBytes += file.item.size;
	wasted.sort((a, b) => b.size - a.size);
	return {
		layers: stats,
		final,
		wasted,
		wastedBytes: wasted.reduce((sum, w) => sum + w.size, 0),
		finalBytes,
	};
}

// ---- Folder tree ------------------------------------------------------------------------------

export interface TreeNode {
	name: string;
	path: string;
	folder: boolean;
	size: number;
	files: number;
	children: TreeNode[];
	file?: FinalFile;
}

/** The final filesystem as folders, each with the total size of what is inside, biggest first. */
export function buildTree(final: ReadonlyMap<string, FinalFile>): TreeNode {
	const root: TreeNode = { name: '', path: '', folder: true, size: 0, files: 0, children: [] };
	const folders = new Map<string, TreeNode>([['', root]]);
	const folder = (path: string): TreeNode => {
		const known = folders.get(path);
		if (known) return known;
		const slash = path.lastIndexOf('/');
		const node: TreeNode = {
			name: path.slice(slash + 1),
			path,
			folder: true,
			size: 0,
			files: 0,
			children: [],
		};
		folders.set(path, node);
		folder(slash < 0 ? '' : path.slice(0, slash)).children.push(node);
		return node;
	};
	for (const [path, file] of final) {
		if (file.item.type === 'directory') {
			folder(path).file = file;
			continue;
		}
		const slash = path.lastIndexOf('/');
		const size = file.item.type === 'file' ? file.item.size : 0;
		folder(slash < 0 ? '' : path.slice(0, slash)).children.push({
			name: path.slice(slash + 1),
			path,
			folder: false,
			size,
			files: 1,
			children: [],
			file,
		});
	}
	const total = (node: TreeNode): void => {
		if (!node.folder) return;
		node.size = 0;
		node.files = 0;
		for (const child of node.children) {
			total(child);
			node.size += child.size;
			node.files += child.files;
		}
		node.children.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
	};
	total(root);
	return root;
}

// ---- Findings ---------------------------------------------------------------------------------

const PUBLIC_PLACES =
	/(^|\/)(etc\/ssl\/certs|usr\/(local\/)?share\/ca-certificates|usr\/share\/doc|usr\/share\/man|node_modules|site-packages|dist-packages|vendor\/bundle|gems|test|tests|testdata|fixtures|examples?)\//;

/** Why a file in an image deserves a second look, or "" if it doesn't. */
export function sensitiveReason(path: string): string {
	const lower = path.toLowerCase();
	const base = lower.slice(lower.lastIndexOf('/') + 1);
	if (PUBLIC_PLACES.test(lower)) return '';
	if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) return 'SSH private key';
	if (/\.(key|p12|pfx|jks|keystore)$/.test(base)) return 'Private key or keystore';
	if (/\.pem$/.test(base) && /(key|private|secret)/.test(base)) return 'Private key';
	if (base === '.env' || /^\.env\.(?!example|sample|template|dist)/.test(base)) return 'Environment file';
	if (base === '.npmrc' || base === '.pypirc' || base === '.netrc' || base === '.git-credentials')
		return 'Stored login for a package registry or Git';
	if (/(^|\/)\.aws\/credentials$/.test(lower)) return 'AWS credentials';
	if (/(^|\/)\.docker\/config\.json$/.test(lower)) return 'Docker registry login';
	if (/(^|\/)\.kube\/config$/.test(lower)) return 'Kubernetes credentials';
	if (/\.tfstate(\.backup)?$/.test(base) || base === 'terraform.tfvars')
		return 'Terraform state or variables';
	if (base === '.htpasswd') return 'Password file';
	if (/(^|\/)\.git\/config$/.test(lower)) return 'Git repository (history may hold secrets)';
	if (/^(secrets?|credentials?)\.(ya?ml|json|txt|properties)$/.test(base)) return 'Secrets file';
	return '';
}

const SECRET_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;

/** Environment variables whose names say they hold a secret and that have a value baked in. */
export function secretEnv(env: readonly [string, string][]): string[] {
	return env
		.filter(([name, value]) => SECRET_NAME.test(name) && value.trim() && !/_(FILE|PATH|DIR)$/i.test(name))
		.map(([name]) => name);
}

/** Share of the shipped bytes that the final filesystem uses: 1 = nothing wasted. */
export function efficiency(analysis: Analysis): number {
	const shipped = analysis.layers.reduce((sum, layer) => sum + layer.bytes, 0);
	return shipped ? Math.max(0, 1 - analysis.wastedBytes / shipped) : 1;
}

export function modeText(item: TarItem): string {
	const kind = item.type === 'directory' ? 'd' : item.type === 'symlink' ? 'l' : '-';
	const bits = 'rwxrwxrwx';
	let out = '';
	for (let i = 0; i < 9; i++) out += item.mode & (1 << (8 - i)) ? bits[i] : '-';
	if (item.mode & 0o4000) out = `${out.slice(0, 2)}${out[2] === 'x' ? 's' : 'S'}${out.slice(3)}`;
	return kind + out;
}
