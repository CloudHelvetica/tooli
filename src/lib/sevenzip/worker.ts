/// <reference lib="webworker" />
/**
 * Runs 7-Zip (compiled to WebAssembly) off the main thread. Every command gets a fresh 7-Zip
 * instance from one compiled module: 7-Zip reports some failures, such as a wrong password, by
 * throwing out of `main`, which leaves an instance unusable. Input files are mounted read-only
 * with WORKERFS, so a multi-gigabyte disk image is read in place, not copied into memory.
 */
import SevenZip from '7z-wasm';
import {
	createSwitches,
	explainFailure,
	parseListing,
	safeEntryPath,
	type ArchiveListing,
	type CreateOptions,
} from './listing';

export type Request =
	| { id: number; type: 'list'; wasm: string; file: File; password: string }
	| { id: number; type: 'extract'; wasm: string; file: File; password: string; paths: string[] | 'all' }
	| {
			id: number;
			type: 'create';
			wasm: string;
			files: { path: string; file: File }[];
			options: CreateOptions;
	  };

export interface Extracted {
	path: string;
	data: Uint8Array;
}

export type Response =
	| { id: number; ok: true; listing?: ArchiveListing; files?: Extracted[]; archive?: Uint8Array }
	| { id: number; ok: false; error: string; needsPassword?: boolean };

let compiled: Promise<WebAssembly.Module> | undefined;

async function instance(wasm: string) {
	compiled ??= WebAssembly.compileStreaming(fetch(wasm)).catch((error) => {
		compiled = undefined;
		throw new Error(`7-Zip couldn’t be loaded: ${error instanceof Error ? error.message : error}`);
	});
	const module = await compiled;
	const output: string[] = [];
	const options = {
		print: (line: string) => output.push(line),
		printErr: (line: string) => output.push(line),
		// Instantiate from the module compiled once, rather than fetching and compiling per command.
		instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) {
			WebAssembly.instantiate(module, imports).then(done);
			return {};
		},
	};
	const sevenZip = await SevenZip(options as Parameters<typeof SevenZip>[0]);
	return { sevenZip, output };
}

type SevenZipModule = Awaited<ReturnType<typeof instance>>['sevenZip'];

/** Runs one 7-Zip command; throws a readable error if it fails. */
function run(sevenZip: SevenZipModule, output: string[], args: string[], hadPassword: boolean) {
	let code: number;
	try {
		// Emscripten's callMain returns the exit code, though the typings say void.
		code = (sevenZip.callMain(['-bd', '-sccUTF-8', '-y', ...args]) as unknown as number | undefined) ?? 0;
	} catch {
		code = -1;
	}
	const text = output.join('\n');
	// 1 is a warning (some files couldn't be read, say), which still leaves a usable result.
	if (code !== 0 && code !== 1) {
		const error = new Error(explainFailure(text, hadPassword)) as Error & { needsPassword?: boolean };
		error.needsPassword = !hadPassword && /encrypted|password/i.test(error.message);
		throw error;
	}
	return text;
}

/** Mounts a picked file read-only at /in/<name>; returns its path. */
function mount(sevenZip: SevenZipModule, files: { path: string; file: File }[]) {
	sevenZip.FS.mkdir('/in');
	sevenZip.FS.mount(
		sevenZip.WORKERFS,
		{ blobs: files.map(({ path, file }) => ({ name: path, data: file })) },
		'/in',
	);
}

/** The password switch: 7-Zip would otherwise stop and ask for one on a terminal there isn't. */
const passwordSwitch = (password: string) => `-p${password}`;

function walk(sevenZip: SevenZipModule, dir: string, prefix: string, out: Extracted[]) {
	for (const name of sevenZip.FS.readdir(dir)) {
		if (name === '.' || name === '..') continue;
		const full = `${dir}/${name}`;
		const stat = sevenZip.FS.stat(full);
		const path = prefix ? `${prefix}/${name}` : name;
		if (sevenZip.FS.isDir(stat.mode)) walk(sevenZip, full, path, out);
		else if (sevenZip.FS.isFile(stat.mode)) out.push({ path, data: sevenZip.FS.readFile(full) });
	}
}

async function handle(request: Request): Promise<Response> {
	if (request.type === 'create') {
		const { sevenZip, output } = await instance(request.wasm);
		mount(
			sevenZip,
			request.files.map(({ path, file }) => ({ path: safeEntryPath(path) ?? file.name, file })),
		);
		sevenZip.FS.mkdir('/out');
		sevenZip.FS.chdir('/in');
		const tops = [
			...new Set(request.files.map(({ path, file }) => (safeEntryPath(path) ?? file.name).split('/')[0])),
		];
		const name = `/out/archive.${request.options.format}`;
		run(sevenZip, output, ['a', ...createSwitches(request.options), name, '--', ...tops], false);
		const archive = sevenZip.FS.readFile(name);
		return { id: request.id, ok: true, archive };
	}

	const { sevenZip, output } = await instance(request.wasm);
	const name = request.file.name.replace(/[/\\]/g, '_') || 'archive';
	mount(sevenZip, [{ path: name, file: request.file }]);
	const hadPassword = request.password !== '';
	if (request.type === 'list') {
		const text = run(
			sevenZip,
			output,
			['l', '-slt', passwordSwitch(request.password), `/in/${name}`],
			hadPassword,
		);
		return { id: request.id, ok: true, listing: parseListing(text) };
	}
	sevenZip.FS.mkdir('/out');
	const paths = request.paths === 'all' ? [] : request.paths;
	run(
		sevenZip,
		output,
		[
			'x',
			passwordSwitch(request.password),
			'-o/out',
			...(paths.length ? ['-spd'] : []),
			`/in/${name}`,
			...(paths.length ? ['--', ...paths] : []),
		],
		hadPassword,
	);
	const files: Extracted[] = [];
	walk(sevenZip, '/out', '', files);
	return { id: request.id, ok: true, files };
}

self.addEventListener('message', async (event: MessageEvent<Request>) => {
	const { id } = event.data;
	try {
		const response = await handle(event.data);
		const transfer: Transferable[] = [];
		if (response.ok) {
			for (const file of response.files ?? []) transfer.push(file.data.buffer);
			if (response.archive) transfer.push(response.archive.buffer);
		}
		self.postMessage(response, transfer);
	} catch (error) {
		self.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
			needsPassword: (error as { needsPassword?: boolean }).needsPassword,
		} satisfies Response);
	}
});
