/**
 * A read-only Git repository reader: refs, loose objects, packfiles with deltas, commits, trees
 * and tree-to-tree diffs. It needs only a way to read files from the `.git` folder, so the same
 * code serves a folder picked on disk, a zip or a tar. Pure (Node and browsers); inflating uses
 * the platform's DecompressionStream.
 */

export class GitError extends Error {}

/** Access to the files of a `.git` folder. Paths are relative to it, with "/" separators. */
export interface GitFiles {
	/** A whole file, or undefined if it doesn't exist. */
	read(path: string): Promise<Uint8Array | undefined>;
	/** Bytes [start, end) of a file that exists. */
	slice(path: string, start: number, end: number): Promise<Uint8Array>;
	/** Size in bytes of a file that exists. */
	size(path: string): Promise<number>;
	/** Paths of every file under a folder, at any depth. Empty if the folder doesn't exist. */
	list(folder: string): Promise<string[]>;
}

export type ObjectType = 'commit' | 'tree' | 'blob' | 'tag';

export interface GitObject {
	type: ObjectType;
	data: Uint8Array;
}

export interface Person {
	name: string;
	email: string;
	/** Seconds since 1970. */
	time: number;
	/** Their UTC offset as written, e.g. "+0200". */
	zone: string;
}

export interface Commit {
	oid: string;
	tree: string;
	parents: string[];
	author: Person;
	committer: Person;
	message: string;
	/** True when the commit carries a GPG or SSH signature (not verified). */
	signed: boolean;
}

export interface TreeEntry {
	name: string;
	/** Octal mode as stored: "40000" folder, "100644" file, "100755" program, "120000" link, "160000" submodule. */
	mode: string;
	oid: string;
}

export interface Ref {
	/** Full name, e.g. "refs/heads/main". */
	name: string;
	/** Short name, e.g. "main" or "origin/main". */
	short: string;
	kind: 'branch' | 'tag' | 'remote' | 'other';
	/** The commit it leads to (annotated tags are followed). */
	oid: string;
}

export interface FileChange {
	path: string;
	status: 'added' | 'deleted' | 'modified';
	/** Blob ids before and after; undefined on the side where the file doesn't exist. */
	before?: string;
	after?: string;
	/** Set for links and submodules, which have no text to compare. */
	special?: 'link' | 'submodule';
}

const utf8 = new TextDecoder();
const latin1 = new TextDecoder('latin1');
const TYPES: Record<number, ObjectType> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };

export const isTree = (entry: TreeEntry) => entry.mode === '40000';

function hex(bytes: Uint8Array): string {
	let out = '';
	for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
	return out;
}

export async function inflate(data: Uint8Array): Promise<Uint8Array> {
	try {
		const stream = new Blob([data as Uint8Array<ArrayBuffer>])
			.stream()
			.pipeThrough(new DecompressionStream('deflate'));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	} catch {
		throw new GitError('An object in the repository is damaged and can’t be unpacked.');
	}
}

// ---- Parsers (pure) ---------------------------------------------------------------------------

function parsePerson(line: string): Person {
	const match = line.match(/^(.*?) ?<([^>]*)> (-?\d+) ([+-]\d{4})$/);
	if (!match) return { name: line, email: '', time: 0, zone: '+0000' };
	return { name: match[1]!, email: match[2]!, time: Number(match[3]), zone: match[4]! };
}

/** Headers up to the first blank line (continuation lines start with a space), then the message. */
function parseHeaders(data: Uint8Array): { headers: [string, string][]; message: string } {
	const text = utf8.decode(data);
	const split = text.indexOf('\n\n');
	const head = split < 0 ? text : text.slice(0, split);
	const headers: [string, string][] = [];
	for (const line of head.split('\n')) {
		if (line.startsWith(' ') && headers.length) headers.at(-1)![1] += `\n${line.slice(1)}`;
		else {
			const space = line.indexOf(' ');
			headers.push(space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)]);
		}
	}
	return { headers, message: split < 0 ? '' : text.slice(split + 2) };
}

export function parseCommit(oid: string, data: Uint8Array): Commit {
	const { headers, message } = parseHeaders(data);
	const get = (key: string) => headers.find(([k]) => k === key)?.[1] ?? '';
	return {
		oid,
		tree: get('tree'),
		parents: headers.filter(([k]) => k === 'parent').map(([, v]) => v),
		author: parsePerson(get('author')),
		committer: parsePerson(get('committer')),
		message,
		signed: headers.some(([k]) => k === 'gpgsig' || k === 'gpgsig-sha256'),
	};
}

export interface Tag {
	object: string;
	type: string;
	name: string;
	tagger?: Person;
	message: string;
}

export function parseTag(data: Uint8Array): Tag {
	const { headers, message } = parseHeaders(data);
	const get = (key: string) => headers.find(([k]) => k === key)?.[1];
	const tagger = get('tagger');
	return {
		object: get('object') ?? '',
		type: get('type') ?? '',
		name: get('tag') ?? '',
		tagger: tagger ? parsePerson(tagger) : undefined,
		message,
	};
}

export function parseTree(data: Uint8Array): TreeEntry[] {
	const entries: TreeEntry[] = [];
	let at = 0;
	while (at < data.length) {
		const space = data.indexOf(0x20, at);
		const nul = data.indexOf(0, space);
		if (space < 0 || nul < 0 || nul + 20 > data.length)
			throw new GitError('A folder listing in the repository is damaged.');
		entries.push({
			mode: latin1.decode(data.subarray(at, space)),
			name: utf8.decode(data.subarray(space + 1, nul)),
			oid: hex(data.subarray(nul + 1, nul + 21)),
		});
		at = nul + 21;
	}
	return entries;
}

/** Rebuild an object from its base and a Git delta (copy and insert instructions). */
export function applyDelta(base: Uint8Array, delta: Uint8Array): Uint8Array {
	let at = 0;
	const size = () => {
		let value = 0;
		let shift = 1;
		for (;;) {
			const byte = delta[at++]!;
			value += (byte & 0x7f) * shift;
			if (!(byte & 0x80)) return value;
			shift *= 128;
		}
	};
	const baseSize = size();
	const resultSize = size();
	if (baseSize !== base.length)
		throw new GitError('A packed object doesn’t match the object it was built from.');
	const out = new Uint8Array(resultSize);
	let written = 0;
	while (at < delta.length) {
		const op = delta[at++]!;
		if (op & 0x80) {
			let offset = 0;
			let length = 0;
			if (op & 0x01) offset = delta[at++]!;
			if (op & 0x02) offset |= delta[at++]! << 8;
			if (op & 0x04) offset |= delta[at++]! << 16;
			if (op & 0x08) offset += delta[at++]! * 0x1000000;
			if (op & 0x10) length = delta[at++]!;
			if (op & 0x20) length |= delta[at++]! << 8;
			if (op & 0x40) length |= delta[at++]! << 16;
			if (!length) length = 0x10000;
			if (offset + length > base.length || written + length > resultSize) {
				throw new GitError('A packed object is damaged.');
			}
			out.set(base.subarray(offset, offset + length), written);
			written += length;
		} else if (op) {
			if (at + op > delta.length || written + op > resultSize)
				throw new GitError('A packed object is damaged.');
			out.set(delta.subarray(at, at + op), written);
			at += op;
			written += op;
		} else throw new GitError('A packed object is damaged.');
	}
	if (written !== resultSize) throw new GitError('A packed object is damaged.');
	return out;
}

export interface PackIndex {
	count: number;
	/** Offset of an object in the packfile, or undefined if it isn't in this pack. */
	find(oid: string): number | undefined;
	/** Every object offset, ascending, then the offset where the pack's trailer starts. */
	boundaries(packSize: number): Float64Array;
	/** Ids starting with these hex digits. */
	withPrefix(prefix: string, limit: number): string[];
}

/** Parse a version 2 pack index (.idx). */
export function parsePackIndex(bytes: Uint8Array): PackIndex {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 8 + 1024 + 40 || view.getUint32(0) !== 0xff744f63 || view.getUint32(4) !== 2) {
		throw new GitError('A pack index is in a format this tool can’t read (only version 2 is supported).');
	}
	const fanout = 8;
	const count = view.getUint32(fanout + 255 * 4);
	const names = fanout + 1024;
	const offsets = names + count * 24;
	const large = offsets + count * 4;
	if (large > bytes.length) throw new GitError('A pack index is cut short.');
	const offsetAt = (i: number) => {
		const value = view.getUint32(offsets + i * 4);
		if (!(value & 0x80000000)) return value;
		return Number(view.getBigUint64(large + (value & 0x7fffffff) * 8));
	};
	const compare = (i: number, target: Uint8Array) => {
		const start = names + i * 20;
		for (let b = 0; b < 20; b++) {
			const diff = bytes[start + b]! - target[b]!;
			if (diff) return diff;
		}
		return 0;
	};
	return {
		count,
		find(oid) {
			const target = new Uint8Array(20);
			for (let i = 0; i < 20; i++) target[i] = parseInt(oid.slice(i * 2, i * 2 + 2), 16);
			let low = target[0] ? view.getUint32(fanout + (target[0] - 1) * 4) : 0;
			let high = view.getUint32(fanout + target[0]! * 4);
			while (low < high) {
				const mid = (low + high) >>> 1;
				const order = compare(mid, target);
				if (order === 0) return offsetAt(mid);
				if (order < 0) low = mid + 1;
				else high = mid;
			}
			return undefined;
		},
		boundaries(packSize) {
			const all = new Float64Array(count + 1);
			for (let i = 0; i < count; i++) all[i] = offsetAt(i);
			all[count] = packSize - 20;
			return all.sort();
		},
		withPrefix(prefix, limit) {
			const out: string[] = [];
			const first = parseInt(prefix.slice(0, 2).padEnd(2, '0'), 16);
			const last = parseInt(prefix.slice(0, 2).padEnd(2, 'f'), 16);
			const from = first ? view.getUint32(fanout + (first - 1) * 4) : 0;
			const to = view.getUint32(fanout + last * 4);
			for (let i = from; i < to && out.length < limit; i++) {
				const oid = hex(bytes.subarray(names + i * 20, names + i * 20 + 20));
				if (oid.startsWith(prefix)) out.push(oid);
			}
			return out;
		},
	};
}

/** `packed-refs`: "<oid> <name>" lines; a "^<oid>" line gives the commit an annotated tag points at. */
export function parsePackedRefs(text: string): Map<string, { oid: string; peeled?: string }> {
	const refs = new Map<string, { oid: string; peeled?: string }>();
	let last: { oid: string; peeled?: string } | undefined;
	for (const line of text.split('\n')) {
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('^')) {
			if (last) last.peeled = line.slice(1).trim();
			continue;
		}
		const space = line.indexOf(' ');
		if (space !== 40) continue;
		last = { oid: line.slice(0, 40) };
		refs.set(line.slice(41).trim(), last);
	}
	return refs;
}

function refKind(name: string): Ref['kind'] {
	if (name.startsWith('refs/heads/')) return 'branch';
	if (name.startsWith('refs/tags/')) return 'tag';
	if (name.startsWith('refs/remotes/')) return 'remote';
	return 'other';
}

// ---- The repository ---------------------------------------------------------------------------

interface Pack {
	path: string;
	index: PackIndex;
	size: number;
	bounds?: Float64Array;
}

const OID = /^[0-9a-f]{40}$/;
const CACHE_BYTES = 64 * 1024 * 1024;

export class Repo {
	/** The branch HEAD is on ("refs/heads/main"), if it is on one. */
	headRef?: string;
	/** The commit HEAD leads to; undefined in a repository with no commits yet. */
	head?: string;
	refs: Ref[] = [];
	private packs: Pack[] = [];
	private cache = new Map<string, GitObject>();
	private cacheBytes = 0;

	private constructor(private readonly files: GitFiles) {}

	get packCount(): number {
		return this.packs.length;
	}
	get packedObjects(): number {
		return this.packs.reduce((sum, pack) => sum + pack.index.count, 0);
	}

	static async open(files: GitFiles): Promise<Repo> {
		const headFile = await files.read('HEAD');
		if (!headFile)
			throw new GitError(
				'That isn’t a Git repository: there is no HEAD file. Choose the project folder, or its .git folder.',
			);
		const config = utf8.decode((await files.read('config')) ?? new Uint8Array());
		if (/objectformat\s*=\s*sha256/i.test(config)) {
			throw new GitError('This repository uses SHA-256 object names, which this viewer can’t read yet.');
		}
		if (/refstorage\s*=\s*reftable/i.test(config)) {
			throw new GitError(
				'This repository stores its branches in the newer “reftable” format, which this viewer can’t read yet.',
			);
		}
		const repo = new Repo(files);
		for (const path of await files.list('objects/pack')) {
			if (!path.endsWith('.idx')) continue;
			const packPath = `${path.slice(0, -4)}.pack`;
			const idx = await files.read(path);
			if (!idx) continue;
			try {
				repo.packs.push({ path: packPath, index: parsePackIndex(idx), size: await files.size(packPath) });
			} catch (err) {
				// A pack whose index we can't use (or whose .pack is missing): its objects simply won't be found.
				if (!(err instanceof GitError)) continue;
			}
		}
		await repo.loadRefs(utf8.decode(headFile).trim());
		return repo;
	}

	private async loadRefs(head: string): Promise<void> {
		const packed = parsePackedRefs(utf8.decode((await this.files.read('packed-refs')) ?? new Uint8Array()));
		const raw = new Map<string, string>();
		for (const [name, ref] of packed) raw.set(name, ref.oid);
		for (const path of await this.files.list('refs')) {
			const text = utf8.decode((await this.files.read(path)) ?? new Uint8Array()).trim();
			if (OID.test(text)) raw.set(path, text);
			else if (text.startsWith('ref: ')) {
				const target = raw.get(text.slice(5)) ?? packed.get(text.slice(5))?.oid;
				if (target) raw.set(path, target);
			}
		}
		const refs: Ref[] = [];
		for (const [name, oid] of raw) {
			if (name.endsWith('/HEAD') && name.startsWith('refs/remotes/')) continue;
			const commit = packed.get(name)?.peeled ?? (await this.peel(oid).catch(() => undefined));
			if (!commit) continue;
			const kind = refKind(name);
			refs.push({ name, kind, oid: commit, short: name.replace(/^refs\/(heads|tags|remotes)\//, '') });
		}
		const order = { branch: 0, remote: 1, tag: 2, other: 3 };
		this.refs = refs.sort(
			(a, b) => order[a.kind] - order[b.kind] || a.short.localeCompare(b.short, undefined, { numeric: true }),
		);
		if (head.startsWith('ref: ')) {
			this.headRef = head.slice(5).trim();
			this.head = this.refs.find((ref) => ref.name === this.headRef)?.oid;
		} else if (OID.test(head)) this.head = head;
	}

	/** Follow annotated tags down to the commit they name. */
	async peel(oid: string): Promise<string | undefined> {
		for (let hops = 0; hops < 8; hops++) {
			const object = await this.object(oid);
			if (object.type === 'commit') return oid;
			if (object.type !== 'tag') return undefined;
			oid = parseTag(object.data).object;
		}
		return undefined;
	}

	private remember(key: string, object: GitObject): GitObject {
		this.cache.set(key, object);
		this.cacheBytes += object.data.length;
		while (this.cacheBytes > CACHE_BYTES && this.cache.size > 1) {
			const [oldest, value] = this.cache.entries().next().value!;
			this.cache.delete(oldest);
			this.cacheBytes -= value.data.length;
		}
		return object;
	}

	/** Read any object by its full id. Throws GitError if it is missing (as in a shallow clone). */
	async object(oid: string): Promise<GitObject> {
		const cached = this.cache.get(oid);
		if (cached) return cached;
		if (!OID.test(oid)) throw new GitError(`“${oid}” is not an object id.`);
		const loose = await this.files.read(`objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
		if (loose) {
			const raw = await inflate(loose);
			const nul = raw.indexOf(0);
			const type = latin1.decode(raw.subarray(0, nul)).split(' ')[0] as ObjectType;
			return this.remember(oid, { type, data: raw.subarray(nul + 1) });
		}
		for (const pack of this.packs) {
			const offset = pack.index.find(oid);
			if (offset !== undefined) return this.remember(oid, await this.packed(pack, offset, 0));
		}
		throw new GitError(
			`Object ${oid.slice(0, 10)} is not in this repository (a shallow or partial clone leaves history out).`,
		);
	}

	private async packed(pack: Pack, offset: number, depth: number): Promise<GitObject> {
		const key = `${pack.path}@${offset}`;
		const cached = this.cache.get(key);
		if (cached) return cached;
		if (depth > 200) throw new GitError('A packed object has an impossibly long chain of changes.');
		pack.bounds ??= pack.index.boundaries(pack.size);
		// The next object's offset tells us exactly where this one's compressed bytes end.
		let low = 0;
		let high = pack.bounds.length - 1;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (pack.bounds[mid]! <= offset) low = mid + 1;
			else high = mid;
		}
		const end = pack.bounds[low]!;
		if (end <= offset) throw new GitError('A pack index points outside its packfile.');
		const raw = await this.files.slice(pack.path, offset, end);
		let at = 0;
		let byte = raw[at++]!;
		const kind = (byte >> 4) & 7;
		while (byte & 0x80) byte = raw[at++]!;
		let object: GitObject;
		if (kind === 6) {
			byte = raw[at++]!;
			let back = byte & 0x7f;
			while (byte & 0x80) {
				byte = raw[at++]!;
				back = (back + 1) * 128 + (byte & 0x7f);
			}
			const base = await this.packed(pack, offset - back, depth + 1);
			object = { type: base.type, data: applyDelta(base.data, await inflate(raw.subarray(at))) };
		} else if (kind === 7) {
			const base = await this.object(hex(raw.subarray(at, at + 20)));
			object = { type: base.type, data: applyDelta(base.data, await inflate(raw.subarray(at + 20))) };
		} else {
			const type = TYPES[kind];
			if (!type) throw new GitError('A packfile holds an object of an unknown kind.');
			object = { type, data: await inflate(raw.subarray(at)) };
		}
		return this.remember(key, object);
	}

	async commit(oid: string): Promise<Commit> {
		const object = await this.object(oid);
		if (object.type !== 'commit')
			throw new GitError(`${oid.slice(0, 10)} is a ${object.type}, not a commit.`);
		return parseCommit(oid, object.data);
	}

	async tree(oid: string): Promise<TreeEntry[]> {
		const object = await this.object(oid);
		if (object.type !== 'tree') throw new GitError(`${oid.slice(0, 10)} is a ${object.type}, not a folder.`);
		return parseTree(object.data);
	}

	async blob(oid: string): Promise<Uint8Array> {
		const object = await this.object(oid);
		if (object.type !== 'blob') throw new GitError(`${oid.slice(0, 10)} is a ${object.type}, not a file.`);
		return object.data;
	}

	/** Turn what a person typed (a ref name or the start of a commit id) into a commit id. */
	async resolve(input: string): Promise<string | undefined> {
		const text = input.trim();
		const ref = this.refs.find((r) => r.name === text || r.short === text);
		if (ref) return ref.oid;
		if (!/^[0-9a-f]{4,40}$/i.test(text)) return undefined;
		const prefix = text.toLowerCase();
		const found = new Set<string>();
		if (prefix.length === 40) found.add(prefix);
		else {
			for (const pack of this.packs) for (const oid of pack.index.withPrefix(prefix, 3)) found.add(oid);
			for (const path of await this.files.list(`objects/${prefix.slice(0, 2)}`)) {
				const oid = path.replace(/^objects\//, '').replace('/', '');
				if (OID.test(oid) && oid.startsWith(prefix)) found.add(oid);
			}
		}
		if (found.size !== 1) return undefined;
		return this.peel([...found][0]!).catch(() => undefined);
	}

	/**
	 * History from `start`, newest first (by commit date, as `git log` orders it). Commits whose
	 * objects are missing end that line of history quietly, which is what a shallow clone looks like.
	 */
	async *log(start: string): AsyncGenerator<Commit> {
		const seen = new Set<string>([start]);
		const queue: Commit[] = [];
		const push = async (oid: string) => {
			let commit: Commit;
			try {
				commit = await this.commit(oid);
			} catch {
				return;
			}
			let low = 0;
			let high = queue.length;
			while (low < high) {
				const mid = (low + high) >>> 1;
				if (queue[mid]!.committer.time >= commit.committer.time) low = mid + 1;
				else high = mid;
			}
			queue.splice(low, 0, commit);
		};
		await push(start);
		while (queue.length) {
			const commit = queue.shift()!;
			yield commit;
			for (const parent of commit.parents) {
				if (seen.has(parent)) continue;
				seen.add(parent);
				await push(parent);
			}
		}
	}

	/** The entry at `path` in a tree ("" is the tree itself), or undefined. */
	async entryAt(tree: string, path: string): Promise<TreeEntry | undefined> {
		let entry: TreeEntry = { name: '', mode: '40000', oid: tree };
		for (const part of path.split('/').filter(Boolean)) {
			if (!isTree(entry)) return undefined;
			const next = (await this.tree(entry.oid)).find((e) => e.name === part);
			if (!next) return undefined;
			entry = next;
		}
		return entry;
	}

	/** Files that differ between two trees (either may be undefined: an empty tree). */
	async diffTrees(
		before: string | undefined,
		after: string | undefined,
		limit = 3000,
	): Promise<FileChange[]> {
		const changes: FileChange[] = [];
		const special = (mode?: string): FileChange['special'] =>
			mode === '160000' ? 'submodule' : mode === '120000' ? 'link' : undefined;
		const walk = async (a: string | undefined, b: string | undefined, prefix: string): Promise<void> => {
			if (a === b || changes.length >= limit) return;
			const left = new Map((a ? await this.tree(a) : []).map((e) => [e.name, e]));
			const right = new Map((b ? await this.tree(b) : []).map((e) => [e.name, e]));
			const names = [...new Set([...left.keys(), ...right.keys()])].sort();
			for (const name of names) {
				if (changes.length >= limit) return;
				const x = left.get(name);
				const y = right.get(name);
				if (x && y && x.oid === y.oid && x.mode === y.mode) continue;
				const path = prefix + name;
				const xTree = x && isTree(x);
				const yTree = y && isTree(y);
				if (xTree || yTree) await walk(xTree ? x.oid : undefined, yTree ? y.oid : undefined, `${path}/`);
				const xFile = x && !xTree ? x : undefined;
				const yFile = y && !yTree ? y : undefined;
				if (xFile && yFile) {
					changes.push({
						path,
						status: 'modified',
						before: xFile.oid,
						after: yFile.oid,
						special: special(yFile.mode) ?? special(xFile.mode),
					});
				} else if (xFile)
					changes.push({ path, status: 'deleted', before: xFile.oid, special: special(xFile.mode) });
				else if (yFile)
					changes.push({ path, status: 'added', after: yFile.oid, special: special(yFile.mode) });
			}
		};
		await walk(before, after, '');
		return changes;
	}
}

// ---- Finding the repository in a set of files -------------------------------------------------

/**
 * Given every file path in a picked folder or an archive, find the Git folder: the prefix under
 * which HEAD and objects/ sit. Prefers a ".git" folder nearest the top; falls back to a bare
 * repository. Returns undefined if there is none.
 */
export function findGitDir(paths: Iterable<string>): string | undefined {
	const heads: string[] = [];
	const withObjects = new Set<string>();
	for (const path of paths) {
		if (path === 'HEAD' || path.endsWith('/HEAD')) {
			const prefix = path.slice(0, -4);
			if (!/(^|\/)(refs|logs)\//.test(prefix)) heads.push(prefix);
		}
		const at = path.lastIndexOf('objects/');
		if (at >= 0 && (at === 0 || path[at - 1] === '/')) {
			// "…/objects/ab/cdef" or "…/objects/pack/x.pack": remember every prefix before an "objects/".
			let from = 0;
			for (let i = path.indexOf('objects/', from); i >= 0; i = path.indexOf('objects/', from)) {
				if (i === 0 || path[i - 1] === '/') withObjects.add(path.slice(0, i));
				from = i + 8;
			}
		}
	}
	const candidates = heads.filter((prefix) => withObjects.has(prefix));
	if (!candidates.length) return undefined;
	const depth = (prefix: string) => prefix.split('/').length;
	const dotGit = /(^|\/)\.git\/$/;
	candidates.sort(
		(a, b) => Number(dotGit.test(b)) - Number(dotGit.test(a)) || depth(a) - depth(b) || a.localeCompare(b),
	);
	return candidates[0];
}
