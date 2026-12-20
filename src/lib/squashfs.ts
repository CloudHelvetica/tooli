/**
 * SquashFS 4.0 reader for build scripts: lists a filesystem image held in memory and reads its
 * files, for taking a few kernel modules out of Alpine's modloop (see
 * src/integrations/linux-image.ts). Supports gzip, xz and zstd compression; xz needs a
 * decompressor passed in, because Node has none built in.
 */
import { inflateSync, zstdDecompressSync } from 'node:zlib';

export type Decompress = (data: Uint8Array) => Promise<Uint8Array>;

export class SquashfsError extends Error {}

const METADATA = 8192;
const NO_FRAGMENT = 0xffffffff;

interface Inode {
	type: 'file' | 'directory' | 'symlink' | 'other';
	/** Directories: where their listing is. */
	dirBlock?: number;
	dirOffset?: number;
	dirSize?: number;
	/** Files. */
	size?: number;
	blocksStart?: bigint;
	blockSizes?: number[];
	fragment?: number;
	fragmentOffset?: number;
	/** Symlinks. */
	target?: string;
}

export interface SquashfsEntry {
	path: string;
	type: Inode['type'];
	size: number;
	target?: string;
}

export class Squashfs {
	private view: DataView;
	private blockSize: number;
	private decompress: Decompress;
	private inodeTable?: Promise<Metadata>;
	private dirTable?: Promise<Metadata>;
	private fragments?: Promise<{ start: bigint; size: number }[]>;

	constructor(
		private bytes: Uint8Array,
		options: { xz?: Decompress } = {},
	) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (bytes.length < 96 || this.view.getUint32(0, true) !== 0x73717368)
			throw new SquashfsError('This is not a SquashFS image.');
		if (this.view.getUint16(28, true) !== 4) throw new SquashfsError('Only SquashFS 4.0 is supported.');
		this.blockSize = this.view.getUint32(12, true);
		const compressor = this.view.getUint16(20, true);
		if (compressor === 1) this.decompress = async (data) => inflateSync(data);
		else if (compressor === 6) this.decompress = async (data) => zstdDecompressSync(data);
		else if (compressor === 4 && options.xz) this.decompress = options.xz;
		else throw new SquashfsError(`Unsupported SquashFS compression (${compressor}).`);
	}

	private u64(offset: number): bigint {
		return this.view.getBigUint64(offset, true);
	}

	/** Reads the metadata blocks from `start` up to `end`, joined, with where each block begins. */
	private async metadata(start: bigint, end: bigint): Promise<Metadata> {
		const parts: Uint8Array[] = [];
		const offsets = new Map<number, number>();
		let position = Number(start);
		let length = 0;
		while (position < Number(end)) {
			offsets.set(position - Number(start), length);
			const header = this.view.getUint16(position, true);
			const size = header & 0x7fff;
			const raw = this.bytes.subarray(position + 2, position + 2 + size);
			const data = header & 0x8000 ? raw : await this.decompress(raw);
			parts.push(data);
			length += data.length;
			position += 2 + size;
		}
		const data = new Uint8Array(length);
		let offset = 0;
		for (const part of parts) {
			data.set(part, offset);
			offset += part.length;
		}
		return { data, offsets };
	}

	private tables() {
		const inodeStart = this.u64(64);
		const dirStart = this.u64(72);
		const fragmentStart = this.u64(80);
		const exportStart = this.u64(88);
		const idStart = this.u64(48);
		// The directory table ends where the next table that follows it begins.
		const after = [fragmentStart, exportStart, idStart, this.u64(56), this.u64(40)]
			.filter((value) => value > dirStart && value !== 0xffffffffffffffffn)
			.reduce((a, b) => (a < b ? a : b));
		this.inodeTable ??= this.metadata(inodeStart, dirStart);
		this.dirTable ??= this.metadata(dirStart, after);
		return { inodes: this.inodeTable, dirs: this.dirTable };
	}

	private async fragmentTable() {
		this.fragments ??= (async () => {
			const count = this.view.getUint32(16, true);
			const start = Number(this.u64(80));
			const entries: { start: bigint; size: number }[] = [];
			for (let i = 0; i * 512 < count; i++) {
				const block = this.u64(start + i * 8);
				const meta = await this.metadata(
					block,
					block + BigInt(2 + (this.view.getUint16(Number(block), true) & 0x7fff)),
				);
				const view = new DataView(meta.data.buffer, meta.data.byteOffset, meta.data.byteLength);
				for (let at = 0; at + 16 <= meta.data.length && entries.length < count; at += 16) {
					entries.push({ start: view.getBigUint64(at, true), size: view.getUint32(at + 8, true) });
				}
			}
			return entries;
		})();
		return this.fragments;
	}

	private async inode(ref: bigint): Promise<Inode> {
		const { inodes } = this.tables();
		const table = await inodes;
		const block = table.offsets.get(Number(ref >> 16n));
		if (block === undefined) throw new SquashfsError('Corrupt inode reference.');
		const at = block + Number(ref & 0xffffn);
		const view = new DataView(table.data.buffer, table.data.byteOffset + at);
		const type = view.getUint16(0, true);
		const blocks = (size: number, fragment: number) =>
			fragment === NO_FRAGMENT ? Math.ceil(size / this.blockSize) : Math.floor(size / this.blockSize);
		switch (type) {
			case 1:
				return {
					type: 'directory',
					dirBlock: view.getUint32(16, true),
					dirSize: view.getUint16(24, true),
					dirOffset: view.getUint16(26, true),
				};
			case 8:
				return {
					type: 'directory',
					dirSize: view.getUint32(20, true),
					dirBlock: view.getUint32(24, true),
					dirOffset: view.getUint16(34, true),
				};
			case 2: {
				const size = view.getUint32(28, true);
				const fragment = view.getUint32(20, true);
				const count = blocks(size, fragment);
				return {
					type: 'file',
					blocksStart: BigInt(view.getUint32(16, true)),
					fragment,
					fragmentOffset: view.getUint32(24, true),
					size,
					blockSizes: Array.from({ length: count }, (_, i) => view.getUint32(32 + i * 4, true)),
				};
			}
			case 9: {
				const size = Number(view.getBigUint64(24, true));
				const fragment = view.getUint32(44, true);
				const count = blocks(size, fragment);
				return {
					type: 'file',
					blocksStart: view.getBigUint64(16, true),
					size,
					fragment,
					fragmentOffset: view.getUint32(48, true),
					blockSizes: Array.from({ length: count }, (_, i) => view.getUint32(56 + i * 4, true)),
				};
			}
			case 3:
			case 10: {
				const length = view.getUint32(20, true);
				const bytes = new Uint8Array(view.buffer, view.byteOffset + 24, length);
				return { type: 'symlink', target: new TextDecoder().decode(bytes) };
			}
			default:
				return { type: 'other' };
		}
	}

	private async list(dir: Inode): Promise<{ name: string; ref: bigint }[]> {
		const table = await this.tables().dirs;
		const block = table.offsets.get(dir.dirBlock!);
		if (block === undefined) throw new SquashfsError('Corrupt directory reference.');
		let at = block + dir.dirOffset!;
		const end = at + dir.dirSize! - 3;
		const view = new DataView(table.data.buffer, table.data.byteOffset);
		const entries: { name: string; ref: bigint }[] = [];
		while (at < end) {
			const count = view.getUint32(at, true) + 1;
			const start = view.getUint32(at + 4, true);
			at += 12;
			for (let i = 0; i < count; i++) {
				const offset = view.getUint16(at, true);
				const nameSize = view.getUint16(at + 6, true) + 1;
				const name = new TextDecoder().decode(table.data.subarray(at + 8, at + 8 + nameSize));
				entries.push({ name, ref: (BigInt(start) << 16n) | BigInt(offset) });
				at += 8 + nameSize;
			}
		}
		return entries;
	}

	/** Every entry, depth first, with paths relative to the root ("a/b.ko"). */
	async entries(): Promise<SquashfsEntry[]> {
		const out: SquashfsEntry[] = [];
		const walk = async (inode: Inode, prefix: string) => {
			for (const { name, ref } of await this.list(inode)) {
				const child = await this.inode(ref);
				const path = prefix + name;
				out.push({ path, type: child.type, size: child.size ?? 0, target: child.target });
				if (child.type === 'directory') await walk(child, `${path}/`);
			}
		};
		await walk(await this.inode(this.u64(32)), '');
		return out;
	}

	private async find(path: string): Promise<Inode> {
		let inode = await this.inode(this.u64(32));
		for (const part of path.split('/').filter(Boolean)) {
			if (inode.type !== 'directory') throw new SquashfsError(`${path}: not found`);
			const entry = (await this.list(inode)).find((candidate) => candidate.name === part);
			if (!entry) throw new SquashfsError(`${path}: not found`);
			inode = await this.inode(entry.ref);
		}
		return inode;
	}

	/** A file's contents. */
	async read(path: string): Promise<Uint8Array> {
		const inode = await this.find(path);
		if (inode.type !== 'file') throw new SquashfsError(`${path}: not a file`);
		const out = new Uint8Array(inode.size!);
		let offset = 0;
		let position = Number(inode.blocksStart!);
		for (const word of inode.blockSizes!) {
			const size = word & 0xffffff;
			const length = Math.min(this.blockSize, out.length - offset);
			if (size === 0) {
				offset += length; // a sparse block of zeros
				continue;
			}
			const raw = this.bytes.subarray(position, position + size);
			const data = word & (1 << 24) ? raw : await this.decompress(raw);
			out.set(data.subarray(0, length), offset);
			offset += length;
			position += size;
		}
		if (inode.fragment !== NO_FRAGMENT && offset < out.length) {
			const fragment = (await this.fragmentTable())[inode.fragment!];
			if (!fragment) throw new SquashfsError(`${path}: missing fragment`);
			const size = fragment.size & 0xffffff;
			const raw = this.bytes.subarray(Number(fragment.start), Number(fragment.start) + size);
			const data = fragment.size & (1 << 24) ? raw : await this.decompress(raw);
			out.set(data.subarray(inode.fragmentOffset!, inode.fragmentOffset! + out.length - offset), offset);
		}
		return out;
	}
}

interface Metadata {
	data: Uint8Array;
	/** Offset of each metadata block in the table → its offset in `data`. */
	offsets: Map<number, number>;
}
