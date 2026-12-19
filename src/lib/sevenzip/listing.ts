/**
 * Reads 7-Zip's technical listing (`7zz l -slt`) into the archive's properties and its entries,
 * and the helpers the archive tools share. Pure: no DOM, no WebAssembly.
 */

export interface ArchiveEntry {
	path: string;
	folder: boolean;
	size: number;
	packed?: number;
	modified?: string;
	encrypted: boolean;
	/** Symbolic link target, where the format records one. */
	link?: string;
}

export interface ArchiveListing {
	/** The format 7-Zip found, e.g. "7z", "Rar5", "Iso", "Dmg", "VHDX", "NTFS". */
	type: string;
	/** Other properties of the archive (Method, Solid, Cluster Size…), as 7-Zip names them. */
	properties: Record<string, string>;
	entries: ArchiveEntry[];
}

const num = (value: string | undefined) => (value && /^\d+$/.test(value) ? Number(value) : undefined);

function block(lines: string[]): Record<string, string> {
	const fields: Record<string, string> = {};
	for (const line of lines) {
		const at = line.indexOf(' = ');
		if (at > 0) fields[line.slice(0, at)] = line.slice(at + 3);
		else if (line.endsWith(' =')) fields[line.slice(0, -2)] = '';
	}
	return fields;
}

/** Splits lines into blank-line separated groups. */
function groups(lines: string[]): string[][] {
	const out: string[][] = [];
	let current: string[] = [];
	for (const line of lines) {
		if (line.trim() === '') {
			if (current.length) out.push(current);
			current = [];
		} else current.push(line);
	}
	if (current.length) out.push(current);
	return out;
}

/**
 * Parses `7zz l -slt` output. The archive's own properties follow a `--` line; entries follow a
 * `----------` line, one blank-line separated block each. A disk image that holds another
 * format (a VHD holding NTFS, say) has one `--` section per layer: the innermost one wins.
 */
export function parseListing(output: string): ArchiveListing {
	const lines = output.replace(/\r/g, '').split('\n');
	const dashes = lines.indexOf('----------');
	const head = dashes < 0 ? lines : lines.slice(0, dashes);
	const body = dashes < 0 ? [] : lines.slice(dashes + 1);

	let properties: Record<string, string> = {};
	const start = head.lastIndexOf('--');
	if (start >= 0) properties = block(head.slice(start + 1));
	if (!properties.Type) throw new Error('7-Zip didn’t recognise this file as an archive or disk image.');

	const entries: ArchiveEntry[] = [];
	for (const group of groups(body)) {
		const fields = block(group);
		if (fields.Path === undefined) continue;
		const attributes = fields.Attributes ?? '';
		const folder = fields.Folder === '+' || /^D/.test(attributes) || / d[rwx-]{9}/.test(attributes);
		entries.push({
			path: fields.Path.replace(/\\/g, '/'),
			folder,
			size: num(fields.Size) ?? 0,
			packed: num(fields['Packed Size']),
			modified: fields.Modified || fields.Created || undefined,
			encrypted: fields.Encrypted === '+',
			link: fields['Symbolic Link'] || fields.Link || undefined,
		});
	}
	const { Type: type, Path: _path, ...rest } = properties;
	return { type, properties: rest, entries };
}

/** Formats and file names 7-Zip can open as an archive or image in its own right. */
const NESTED =
	/\.(7z|zip|zipx|rar|r00|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst|lz|lzma|lz4|z|cab|msi|msp|rpm|deb|cpio|ar|a|arj|lzh|lha|wim|swm|esd|chm|iso|img|ima|dmg|vhd|vhdx|vmdk|vdi|qcow|qcow2|hfs|hfsx|apfs|ntfs|fat|ext|ext2|ext3|ext4|squashfs|sqsh|sfs|cramfs|udf|mbr|gpt|uefif|xar|pkg|apm|nsis|exe|jar|apk|epub|docx|xlsx|pptx|odt|crx|xpi|appx|msix)$/i;

/** Whether an entry looks like something to open inside, such as a partition of a disk image. */
export function isNestedArchive(entry: Pick<ArchiveEntry, 'path' | 'folder'>): boolean {
	if (entry.folder) return false;
	const name = entry.path.split('/').pop() ?? '';
	// Partitions of disk images are listed as "0.ntfs", "1.img" and the like.
	return NESTED.test(name) || /^\d+\.\w+$/.test(name);
}

/**
 * A path an extracted file can be written to inside the worker's scratch folder: no absolute
 * paths, no `..`, no empty parts. Returns undefined for a path that has nothing left.
 */
export function safeEntryPath(path: string): string | undefined {
	const parts = path
		.replace(/\\/g, '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..');
	return parts.length ? parts.join('/') : undefined;
}

/** The message to show for a failed 7-Zip run, from what it printed. */
export function explainFailure(output: string, hadPassword: boolean): string {
	if (/Wrong password|Data Error in encrypted|Can ?not open encrypted archive/i.test(output))
		return hadPassword ? 'That password is wrong.' : 'This archive is encrypted. Enter its password.';
	if (/Unexpected end of (archive|data)|Headers Error|Data Error|CRC Failed/i.test(output))
		return 'The archive is damaged or incomplete, so some files couldn’t be read.';
	if (/Can ?not open the file as archive|Is not archive|Cannot open the file as/i.test(output))
		return '7-Zip didn’t recognise this file as an archive or disk image.';
	if (/Unsupported Method/i.test(output)) return 'This archive uses a compression method 7-Zip can’t read.';
	const error = output.match(/ERROR: (.+)/);
	return error ? `7-Zip: ${error[1].trim()}` : '7-Zip couldn’t read this file.';
}

/** Arguments for creating an archive. */
export interface CreateOptions {
	format: '7z' | 'zip';
	password: string;
	/** 7z only: also encrypt the list of file names, so the archive can't be listed without the password. */
	encryptNames: boolean;
	/** 0 (store) to 9 (ultra). */
	level: number;
}

/** 7-Zip command-line switches for `a` (add) with these options. */
export function createSwitches(options: CreateOptions): string[] {
	const level = Math.max(0, Math.min(9, Math.round(options.level)));
	const args = [`-t${options.format}`, `-mx=${level}`];
	if (options.password) {
		args.push(`-p${options.password}`);
		if (options.format === '7z') args.push(`-mhe=${options.encryptNames ? 'on' : 'off'}`);
		else args.push('-mem=AES256');
	}
	return args;
}
