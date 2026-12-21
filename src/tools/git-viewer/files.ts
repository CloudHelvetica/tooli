/**
 * Ways to reach a `.git` folder from the browser: a folder picked with the File System Access
 * API (read lazily, so a large working tree costs nothing), a folder picked through an
 * `<input webkitdirectory>`, a tar or a zip. Each becomes a `GitFiles` for the repository reader.
 */
import { blobCursor, walkTar } from '~/lib/tar-stream';
import { blobSource, extract, readZip } from '~/lib/unzip';
import { findGitDir, GitError, type GitFiles } from './repo';

export interface OpenedRepo {
	files: GitFiles;
	/** A name to show: the project folder's or the archive's. */
	name: string;
}

const NOT_A_REPO = 'No Git repository found there. Choose the project folder (the one that contains .git).';

/** A set of Blobs keyed by path (from a folder input or a tar). */
function fromBlobs(blobs: Map<string, Blob>, prefix: string): GitFiles {
	return {
		read: async (path) => {
			const blob = blobs.get(prefix + path);
			return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
		},
		slice: async (path, start, end) =>
			new Uint8Array(
				await blobs
					.get(prefix + path)!
					.slice(start, end)
					.arrayBuffer(),
			),
		size: async (path) => blobs.get(prefix + path)!.size,
		list: async (folder) => {
			const start = `${prefix}${folder}/`;
			return [...blobs.keys()]
				.filter((name) => name.startsWith(start))
				.map((name) => name.slice(prefix.length));
		},
	};
}

/** Files from `<input type="file" webkitdirectory>`. */
export function fromFileList(list: File[]): OpenedRepo {
	const blobs = new Map<string, Blob>();
	for (const file of list) blobs.set(file.webkitRelativePath || file.name, file);
	const prefix = findGitDir(blobs.keys());
	if (prefix === undefined) throw new GitError(NOT_A_REPO);
	const top = [...blobs.keys()][0]?.split('/')[0] ?? 'repository';
	const name =
		prefix
			.replace(/\/?\.git\/$/, '')
			.split('/')
			.filter(Boolean)
			.at(-1) ?? top;
	return { files: fromBlobs(blobs, prefix), name };
}

/** A folder from `showDirectoryPicker()`: either the project folder or the .git folder itself. */
export async function fromDirectory(root: FileSystemDirectoryHandle): Promise<OpenedRepo> {
	let git = root;
	try {
		git = await root.getDirectoryHandle('.git');
	} catch {
		/* perhaps the .git folder itself, or a bare repository */
	}
	const dirs = new Map<string, Promise<FileSystemDirectoryHandle | undefined>>([['', Promise.resolve(git)]]);
	const dir = (path: string): Promise<FileSystemDirectoryHandle | undefined> => {
		let known = dirs.get(path);
		if (!known) {
			const slash = path.lastIndexOf('/');
			known = dir(slash < 0 ? '' : path.slice(0, slash)).then((parent) =>
				parent?.getDirectoryHandle(path.slice(slash + 1)).catch(() => undefined),
			);
			dirs.set(path, known);
		}
		return known;
	};
	const file = async (path: string): Promise<File | undefined> => {
		const slash = path.lastIndexOf('/');
		const parent = await dir(slash < 0 ? '' : path.slice(0, slash));
		try {
			return await (await parent?.getFileHandle(path.slice(slash + 1)))?.getFile();
		} catch {
			return undefined;
		}
	};
	const walk = async (folder: string, out: string[]): Promise<void> => {
		const handle = await dir(folder);
		if (!handle) return;
		for await (const [name, entry] of (
			handle as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
		).entries()) {
			if (entry.kind === 'directory') await walk(`${folder}/${name}`, out);
			else out.push(`${folder}/${name}`);
		}
	};
	const files: GitFiles = {
		read: async (path) => {
			const found = await file(path);
			return found ? new Uint8Array(await found.arrayBuffer()) : undefined;
		},
		slice: async (path, start, end) =>
			new Uint8Array(await (await file(path))!.slice(start, end).arrayBuffer()),
		size: async (path) => (await file(path))!.size,
		list: async (folder) => {
			const out: string[] = [];
			await walk(folder, out);
			return out;
		},
	};
	if (!(await file('HEAD'))) throw new GitError(NOT_A_REPO);
	return { files, name: root.name === '.git' ? 'repository' : root.name };
}

/** A .tar, .zip (or .tar.gz) that contains a repository's .git folder. */
export async function fromArchive(file: File): Promise<OpenedRepo> {
	const name = file.name.replace(/\.(tar\.gz|tgz|tar|zip)$/i, '');
	const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
	if (head[0] === 0x50 && head[1] === 0x4b) {
		const source = blobSource(file);
		const archive = await readZip(source);
		const items = new Map(
			archive.items.filter((item) => !item.directory).map((item) => [item.name.replace(/\\/g, '/'), item]),
		);
		const prefix = findGitDir(items.keys());
		if (prefix === undefined) throw new GitError('That zip has no Git repository inside (no .git folder).');
		const cache = new Map<string, Promise<Uint8Array>>();
		const bytes = (path: string) => {
			const item = items.get(prefix + path);
			if (!item) return undefined;
			let data = cache.get(path);
			if (!data) cache.set(path, (data = extract(source, item)));
			return data;
		};
		return {
			name,
			files: {
				read: async (path) => bytes(path),
				slice: async (path, start, end) => (await bytes(path)!).subarray(start, end),
				size: async (path) => items.get(prefix + path)!.size,
				list: async (folder) => {
					const start = `${prefix}${folder}/`;
					return [...items.keys()].filter((n) => n.startsWith(start)).map((n) => n.slice(prefix.length));
				},
			},
		};
	}
	let tar: Blob = file;
	if (head[0] === 0x1f && head[1] === 0x8b) {
		tar = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
	}
	const blobs = new Map<string, Blob>();
	try {
		for await (const item of walkTar(blobCursor(tar))) {
			if (item.type === 'file') blobs.set(item.name, tar.slice(item.offset, item.offset + item.size));
		}
	} catch {
		throw new GitError(
			'That file isn’t a zip or tar archive. Choose a repository folder, or an archive of one.',
		);
	}
	const prefix = findGitDir(blobs.keys());
	if (prefix === undefined) throw new GitError('That archive has no Git repository inside (no .git folder).');
	return { files: fromBlobs(blobs, prefix), name };
}
