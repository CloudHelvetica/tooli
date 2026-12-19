/// <reference lib="webworker" />
/**
 * Wireshark's dissectors (wiregasm: Wireshark 4.6 compiled to WebAssembly, GPL-2.0-or-later)
 * running off the main thread. Wiregasm's own files are served unmodified from this site under
 * vendor/wiregasm (see astro.config.ts) and loaded at run time, not bundled: its wrapper as an
 * ES module, its Emscripten loader, and its WebAssembly and data files gzipped (21.5 MB instead
 * of 79 MB), which are inflated here.
 */
import type { TreeNode } from './logic';

export interface FrameRow {
	number: number;
	bg: number;
	fg: number;
	columns: string[];
}

export interface FrameDetail {
	number: number;
	tree: TreeNode[];
	/** Each data source (the frame, reassembled payloads…), base64. */
	sources: { name: string; data: string }[];
	/** Streams this frame can be followed in: [protocol, filter]. */
	follow: [string, string][];
}

export interface Conversation {
	proto: string;
	a: string;
	b: string;
	frames: number;
	bytes: number;
	start: number;
	duration: number;
	filter: string;
}

export interface ExportObject {
	proto: string;
	packet: number;
	host: string;
	type: string;
	name: string;
	size: number;
	token: string;
}

export type Request =
	| { id: number; type: 'init'; base: string }
	| { id: number; type: 'load'; name: string; data: Uint8Array }
	| { id: number; type: 'frames'; filter: string; skip: number; limit: number }
	| { id: number; type: 'frame'; number: number }
	| { id: number; type: 'check'; filter: string }
	| { id: number; type: 'follow'; proto: string; filter: string }
	| { id: number; type: 'conversations' }
	| { id: number; type: 'objects' }
	| { id: number; type: 'download'; token: string };

export type Message =
	| { id: number; ok: true; result: unknown }
	| { id: number; ok: false; error: string }
	| { id: number; progress: { loaded: number; total: number } };

interface Vector<T> {
	size(): number;
	get(i: number): T;
	delete(): void;
}

function list<T>(vector: Vector<T>): T[] {
	try {
		return Array.from({ length: vector.size() }, (_, i) => vector.get(i));
	} finally {
		vector.delete();
	}
}

interface RawTree {
	label: string;
	filter: string;
	start: number;
	length: number;
	data_source_idx: number;
	tree: Vector<RawTree>;
}

const toTree = (nodes: Vector<RawTree>): TreeNode[] =>
	list(nodes).map((node) => ({
		label: node.label,
		filter: node.filter,
		start: node.start,
		length: node.length,
		source: node.data_source_idx,
		children: toTree(node.tree),
	}));

type Wiregasm = any;
let wg: Wiregasm;

async function fetchGz(url: string, onProgress: (loaded: number) => void): Promise<ArrayBuffer> {
	const response = await fetch(url);
	if (!response.ok) throw new Error('The packet dissector isn’t available in this copy of Tooli.');
	const reader = response.body!.getReader();
	const chunks: Uint8Array[] = [];
	let loaded = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		loaded += value.length;
		onProgress(value.length);
	}
	const blob = new Blob(chunks as Uint8Array<ArrayBuffer>[]);
	// A server may already have undone the gzip (Content-Encoding); only inflate real gzip data.
	const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
	if (head[0] !== 0x1f || head[1] !== 0x8b) return blob.arrayBuffer();
	return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function init(id: number, base: string) {
	if (wg) return;
	const sizes = await Promise.all(
		['wiregasm.wasm.gz', 'wiregasm.data.gz'].map(async (name) => {
			const head = await fetch(`${base}/${name}`, { method: 'HEAD' }).catch(() => null);
			return Number(head?.headers.get('content-length')) || 0;
		}),
	);
	const total = sizes[0] + sizes[1];
	let loaded = 0;
	const tick = (bytes: number) => {
		loaded += bytes;
		self.postMessage({ id, progress: { loaded, total } } satisfies Message);
	};
	const [wasmBinary, data, loaderSource, wrapper] = await Promise.all([
		fetchGz(`${base}/wiregasm.wasm.gz`, tick),
		fetchGz(`${base}/wiregasm.data.gz`, tick),
		fetch(`${base}/wiregasm.js`).then((r) => r.text()),
		import(/* @vite-ignore */ `${base}/module.js`),
	]);
	// The Emscripten loader is a UMD script, which a module worker can't importScripts().
	const module = { exports: {} as unknown };
	new Function('module', 'exports', loaderSource)(module, module.exports);
	const instance = new wrapper.Wiregasm();
	await instance.init(module.exports, {
		wasmBinary,
		getPreloadedPackage: () => data,
		locateFile: (path: string) => `${base}/${path}`,
		print: () => {},
		printErr: () => {},
		handleStatus: () => {},
	});
	wg = instance;
}

function conversations(): Conversation[] {
	const out: Conversation[] = [];
	const response = wg.tap({ tap0: 'conv:TCP', tap1: 'conv:UDP' });
	for (const tap of response.taps) {
		const proto = String(tap.proto || tap.tap)
			.replace(/^conv:/, '')
			.toUpperCase();
		for (const c of tap.convs ?? []) {
			out.push({
				proto,
				a: c.sport ? `${c.saddr}:${c.sport}` : c.saddr,
				b: c.dport ? `${c.daddr}:${c.dport}` : c.daddr,
				frames: c.txf + c.rxf,
				bytes: c.txb + c.rxb,
				start: c.start,
				duration: c.stop - c.start,
				filter: c.filter,
			});
		}
	}
	return out.sort((x, y) => y.bytes - x.bytes);
}

const OBJECT_TAPS = ['eo:http', 'eo:smb', 'eo:imf', 'eo:tftp', 'eo:ftp-data', 'eo:dicom'];

function objects(): ExportObject[] {
	const taps = Object.fromEntries(OBJECT_TAPS.map((tap, i) => [`tap${i}`, tap]));
	const response = wg.tap(taps);
	const out: ExportObject[] = [];
	for (const tap of response.taps) {
		const proto = String(tap.tap).replace(/^eo:/, '').toUpperCase();
		for (const o of tap.objects ?? []) {
			out.push({
				proto,
				packet: o.pkt,
				host: o.hostname,
				type: o.type,
				name: o.filename,
				size: o.len,
				token: o._download,
			});
		}
	}
	return out;
}

async function handle(request: Request): Promise<unknown> {
	switch (request.type) {
		case 'init':
			await init(request.id, request.base);
			return null;
		case 'load': {
			const name = request.name.replace(/[^\w.-]+/g, '_') || 'capture.pcap';
			const response = wg.load(name, request.data);
			if (response.code !== 0)
				throw new Error(
					response.error
						? `This capture couldn’t be read: ${response.error}`
						: 'This isn’t a capture file Wireshark can read.',
				);
			return { summary: response.summary, columns: wg.columns() as string[] };
		}
		case 'frames': {
			const response = wg.frames(request.filter, request.skip, request.limit);
			const rows: FrameRow[] = list(
				response.frames as Vector<{ number: number; bg: number; fg: number; columns: Vector<string> }>,
			).map((f) => ({ number: f.number, bg: f.bg, fg: f.fg, columns: list(f.columns) }));
			return { matched: response.matched as number, rows };
		}
		case 'frame': {
			const frame = wg.frame(request.number);
			const detail: FrameDetail = {
				number: frame.number,
				tree: toTree(frame.tree),
				sources: list(frame.data_sources as Vector<{ name: string; data: string }>).map((s) => ({
					name: s.name,
					data: s.data,
				})),
				follow: list(frame.follow as Vector<Vector<string>>).map((pair) => list(pair) as [string, string]),
			};
			list(frame.comments as Vector<string>);
			return detail;
		}
		case 'check':
			return wg.testFilter(request.filter);
		case 'follow': {
			const follow = wg.follow(request.proto, request.filter);
			return {
				client: `${follow.chost}:${follow.cport}`,
				server: `${follow.shost}:${follow.sport}`,
				clientBytes: follow.cbytes,
				serverBytes: follow.sbytes,
				payloads: list(follow.payloads as Vector<{ number: number; server: number; data: string }>).map(
					(p) => ({
						number: p.number,
						fromServer: p.server === 1,
						data: p.data,
					}),
				),
			};
		}
		case 'conversations':
			return conversations();
		case 'objects':
			return objects();
		case 'download': {
			const response = wg.download(request.token);
			if (response.error) throw new Error(response.error);
			return response.download;
		}
	}
}

self.addEventListener('message', async (event: MessageEvent<Request>) => {
	const { id } = event.data;
	try {
		const result = await handle(event.data);
		self.postMessage({ id, ok: true, result } satisfies Message);
	} catch (error) {
		self.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		} satisfies Message);
	}
});
