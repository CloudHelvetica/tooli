/**
 * Reading and writing local files for the file tools, with the server's safety rules: inputs are
 * size-checked and only read; outputs are new files that never replace an existing file or an
 * input, in folders that already exist (pdf_split's output folder is the one exception, see
 * `ensureFolder`).
 */
import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

/** Largest file the file tools will read into memory. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;

const megabytes = (bytes: number) => `${bytes / 1024 / 1024} MB`;

/** Check that `path` is a readable file within the size limit; returns its size. */
export function checkFile(path: string): number {
	let stats;
	try {
		stats = statSync(path);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		throw new Error(code === 'ENOENT' ? `No such file: ${path}` : `Cannot read ${path} (${code}).`);
	}
	if (!stats.isFile()) throw new Error(`Not a file: ${path}`);
	if (stats.size > MAX_FILE_BYTES) throw new Error(`${path} is larger than ${megabytes(MAX_FILE_BYTES)}.`);
	return stats.size;
}

export function readFile(path: string): Uint8Array {
	checkFile(path);
	return new Uint8Array(readFileSync(path));
}

/** Read several files that together must stay within the size limit. */
export function readFiles(paths: readonly string[]): Uint8Array[] {
	const total = paths.reduce((sum, path) => sum + checkFile(path), 0);
	if (total > MAX_FILE_BYTES)
		throw new Error(`These files are larger than ${megabytes(MAX_FILE_BYTES)} together.`);
	return paths.map(readFile);
}

export function readHead(path: string, length: number): Uint8Array {
	const size = checkFile(path);
	const buffer = new Uint8Array(Math.min(size, length));
	const fd = openSync(path, 'r');
	try {
		let read = 0;
		while (read < buffer.length) {
			const n = readSync(fd, buffer, read, buffer.length - read, read);
			if (n === 0) break;
			read += n;
		}
		return buffer.subarray(0, read);
	} finally {
		closeSync(fd);
	}
}

/** `photo.jpg` → `photo-clean.jpg` in the same folder. */
export function siblingPath(path: string, suffix: string): string {
	const ext = extname(path);
	return join(dirname(path), `${basename(path, ext)}${suffix}${ext}`);
}

/**
 * Write a file that must not exist yet and is none of the `inputs`. The folder must exist.
 * Returns the absolute path written.
 */
export function writeNew(
	path: string,
	data: string | Uint8Array,
	inputs: string | readonly string[] = [],
): string {
	const target = resolve(path);
	for (const input of typeof inputs === 'string' ? [inputs] : inputs) {
		if (sameFile(target, input)) throw new Error('The output path is the input file. Choose another path.');
	}
	try {
		writeFileSync(target, data, { flag: 'wx' });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'EEXIST')
			throw new Error(`${target} already exists. Choose a new output path; files are never overwritten.`);
		if (code === 'ENOENT') throw new Error(`The folder ${dirname(target)} does not exist.`);
		throw new Error(`Cannot write ${target} (${code}).`);
	}
	return target;
}

/** Throw if any of these paths exists already, so a multi-file write fails before writing anything. */
export function assertNew(paths: readonly string[]): void {
	for (const path of paths) {
		let exists = true;
		try {
			statSync(path);
		} catch {
			exists = false;
		}
		if (exists)
			throw new Error(`${path} already exists. Choose another folder; files are never overwritten.`);
	}
}

/**
 * Write several new files (see `writeNew`). If one fails, the ones this call wrote are removed
 * again, so nothing is left half done.
 */
export function writeAllNew(
	files: readonly { path: string; data: Uint8Array }[],
	inputs: readonly string[],
): string[] {
	assertNew(files.map((file) => resolve(file.path)));
	const written: string[] = [];
	try {
		for (const file of files) written.push(writeNew(file.path, file.data, inputs));
	} catch (err) {
		for (const path of written) rmSync(path, { force: true });
		throw err;
	}
	return written;
}

/**
 * Make sure `path` is a folder, creating it if it doesn't exist. Only the last folder is created:
 * its parent must exist, so a mistyped path fails instead of making a chain of folders.
 */
export function ensureFolder(path: string): string {
	const target = resolve(path);
	try {
		if (statSync(target).isDirectory()) return target;
		throw new Error(`${target} is a file, not a folder.`);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
	}
	try {
		mkdirSync(target);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'ENOENT') throw new Error(`The folder ${dirname(target)} does not exist.`);
		throw new Error(`Cannot create ${target} (${code}).`);
	}
	return target;
}

function sameFile(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return resolve(a) === resolve(b);
	}
}
