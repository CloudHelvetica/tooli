/** Pure helpers for the ZIP viewer: the folder tree, previews and download names. */
import type { ZipItem } from '~/lib/unzip';
import { safePath } from '~/lib/unzip';

export interface TreeNode {
	/** Last path segment, e.g. "readme.txt". */
	name: string;
	/** Path from the archive root, without a trailing slash. */
	path: string;
	folder: boolean;
	/** The archive entry, if there is one (folders are often implied by their files). */
	item?: ZipItem;
	children: TreeNode[];
	/** Totals over every file below (or the file itself). */
	files: number;
	size: number;
	compressedSize: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Path segments, treating backslashes as separators and ignoring empty segments. */
export function segments(name: string): string[] {
	return name.replace(/\\/g, '/').split('/').filter(Boolean);
}

/** Arrange entries as a folder tree: folders first, then files, in natural order. */
export function buildTree(items: ZipItem[]): TreeNode {
	const root: TreeNode = {
		name: '',
		path: '',
		folder: true,
		children: [],
		files: 0,
		size: 0,
		compressedSize: 0,
	};
	const folders = new Map<string, TreeNode>([['', root]]);

	const folderAt = (parts: string[]): TreeNode => {
		const path = parts.join('/');
		let node = folders.get(path);
		if (node) return node;
		const parent = folderAt(parts.slice(0, -1));
		node = { name: parts.at(-1)!, path, folder: true, children: [], files: 0, size: 0, compressedSize: 0 };
		parent.children.push(node);
		folders.set(path, node);
		return node;
	};

	for (const item of items) {
		const parts = segments(item.name);
		if (!parts.length) continue;
		if (item.directory) {
			folderAt(parts).item = item;
			continue;
		}
		const parent = folderAt(parts.slice(0, -1));
		parent.children.push({
			name: parts.at(-1)!,
			path: parts.join('/'),
			folder: false,
			item,
			children: [],
			files: 1,
			size: item.size,
			compressedSize: item.compressedSize,
		});
	}

	const finish = (node: TreeNode) => {
		if (!node.folder) return;
		node.children.sort((a, b) => Number(b.folder) - Number(a.folder) || collator.compare(a.name, b.name));
		for (const child of node.children) {
			finish(child);
			node.files += child.files;
			node.size += child.size;
			node.compressedSize += child.compressedSize;
		}
	};
	finish(root);
	return root;
}

/** Every file entry at or below `node`. */
export function filesUnder(node: TreeNode): ZipItem[] {
	if (!node.folder) return node.item ? [node.item] : [];
	return node.children.flatMap(filesUnder);
}

/** Folders to open at first: the root's children, and the single top folder most ZIPs have. */
export function initiallyOpen(root: TreeNode): Set<string> {
	const open = new Set<string>(['']);
	let node = root;
	while (node.children.length === 1 && node.children[0]!.folder) {
		node = node.children[0]!;
		open.add(node.path);
	}
	return open;
}

/** Names for a download of `items` from `node`: the folder itself stays as the top level. */
export function downloadNames(node: TreeNode, items: ZipItem[]): string[] {
	const base = segments(node.path).slice(0, -1).join('/');
	return items.map((item) => {
		const path = safePath(item.name);
		const relative = base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
		return relative || 'file';
	});
}

/** Entries whose path contains `query` (case-insensitive), files only. */
export function search(items: ZipItem[], query: string): ZipItem[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	return items.filter((i) => !i.directory && i.name.toLowerCase().includes(q));
}

const TEXT_EXT = new Set(
	(
		'txt md markdown csv tsv json jsonc json5 xml html htm css scss less js mjs cjs ts tsx jsx vue svelte astro ' +
		'yml yaml toml ini cfg conf env properties log sh bash zsh bat cmd ps1 py rb php java kt kts gradle c h cc cpp hpp ' +
		'cs go rs swift m mm sql graphql gql lua pl r dart scala clj ex exs erl hs ml fs vb tex bib rst adoc org ' +
		'gitignore gitattributes editorconfig dockerfile makefile license readme manifest mf plist xhtml opf ncx rels svg'
	).split(' '),
);
const IMAGE_MIME: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	bmp: 'image/bmp',
	ico: 'image/x-icon',
	svg: 'image/svg+xml',
};

/** How to preview a file by name: as text, as an image, or by sniffing its bytes. */
export function previewKind(name: string): { kind: 'text' | 'image' | 'unknown'; mime?: string } {
	const base = segments(name).at(-1)?.toLowerCase() ?? '';
	const ext = base.includes('.') ? base.split('.').pop()! : base;
	if (IMAGE_MIME[ext]) return { kind: 'image', mime: IMAGE_MIME[ext] };
	if (TEXT_EXT.has(ext)) return { kind: 'text' };
	return { kind: 'unknown' };
}

/** Whether bytes look like text: valid UTF-8 without NUL bytes (checks the first 8 KB). */
export function looksLikeText(bytes: Uint8Array): boolean {
	const sample = bytes.subarray(0, 8192);
	if (sample.includes(0)) return false;
	try {
		// A multi-byte character may be cut at the end of the sample.
		new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, trimPartial(sample)));
		return true;
	} catch {
		return false;
	}
}

/** Length of `bytes` without a trailing, incomplete UTF-8 sequence. */
function trimPartial(bytes: Uint8Array): number {
	let end = bytes.length;
	for (let back = 1; back <= 3 && end - back >= 0; back++) {
		const b = bytes[end - back]!;
		if ((b & 0xc0) === 0x80) continue; // continuation byte
		const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
		return need > back ? end - back : end;
	}
	return end;
}

/** "2024-03-05 06:07" in local time. */
export function formatDate(date: Date | undefined): string {
	if (!date || Number.isNaN(date.getTime())) return '';
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Space saved by compression, e.g. "−87%"; empty when nothing was saved or there is nothing. */
export function savedLabel(size: number, compressedSize: number): string {
	if (size <= 0 || compressedSize >= size) return '';
	return `−${Math.round(((size - compressedSize) / size) * 100)}%`;
}
