/// <reference lib="webworker" />
/**
 * Pandoc (3.14, the official WebAssembly build) and, for PDF, the Typst compiler (typst.ts),
 * off the main thread. Both load from this site the first time they're needed: pandoc's 62 MB
 * WebAssembly and Typst's 28 MB are served gzipped (see src/integrations/precompress.ts), and
 * Typst's fonts (Libertinus Serif, DejaVu Sans Mono, New Computer Modern Math; OFL/free licences)
 * are served as they are.
 */
import { fetchGz } from '~/lib/fetch-gz';
import {
	explainPandocError,
	inputById,
	outputById,
	pandocOptions,
	replaceMissingImages,
	type ConvertOptions,
} from './logic';

export type Request = {
	id: number;
	type: 'convert';
	base: string;
	from: string;
	to: string;
	options: ConvertOptions;
	input: { name: string; data: Uint8Array } | { text: string };
};

export interface Output {
	/** The converted document. */
	main: { name: string; data: Uint8Array | string };
	/** Images pulled out of the document, for formats that refer to them by path. */
	media: { name: string; data: Uint8Array }[];
	warnings: string[];
}

export type Message =
	| { id: number; ok: true; result: Output }
	| { id: number; ok: false; error: string }
	| { id: number; status: string; fraction?: number };

const FONTS = [
	'LibertinusSerif-Regular.otf',
	'LibertinusSerif-Bold.otf',
	'LibertinusSerif-Italic.otf',
	'LibertinusSerif-BoldItalic.otf',
	'DejaVuSansMono.ttf',
	'DejaVuSansMono-Bold.ttf',
	'NewCMMath-Regular.otf',
];

/** Drawn where a picture couldn't be included in a PDF. */
const PLACEHOLDER = new TextEncoder().encode(
	'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="60" viewBox="0 0 320 60"><rect width="320" height="60" fill="#eee" stroke="#bbb"/><text x="160" y="35" font-family="sans-serif" font-size="14" fill="#777" text-anchor="middle">Image not included</text></svg>',
);

type Pandoc = Awaited<ReturnType<typeof import('pandoc-wasm/core').createPandocInstance>>;
type Typst = Awaited<
	ReturnType<
		InstanceType<typeof import('@myriaddreamin/typst-ts-web-compiler').TypstCompilerBuilder>['build']
	>
>;

let pandoc: Promise<Pandoc> | undefined;
let typst: Promise<Typst> | undefined;

function status(id: number, text: string, fraction?: number) {
	self.postMessage({ id, status: text, fraction } satisfies Message);
}

function loadPandoc(id: number, base: string): Promise<Pandoc> {
	pandoc ??= (async () => {
		const wasm = await fetchGz(`${base}/pandoc/pandoc.wasm.gz`, (loaded, total) =>
			status(id, 'Downloading pandoc (first time only)…', total ? loaded / total : undefined),
		);
		status(id, 'Starting pandoc…');
		const { createPandocInstance } = await import('pandoc-wasm/core');
		return createPandocInstance(wasm);
	})().catch((error) => {
		pandoc = undefined;
		throw error;
	});
	return pandoc;
}

function loadTypst(id: number, base: string): Promise<Typst> {
	typst ??= (async () => {
		const wasm = await fetchGz(`${base}/typst/typst_ts_web_compiler_bg.wasm.gz`, (loaded, total) =>
			status(id, 'Downloading the PDF typesetter (first time only)…', total ? loaded / total : undefined),
		);
		const fonts = await Promise.all(
			FONTS.map(async (name) => {
				const response = await fetch(`${base}/typst/fonts/${name}`);
				if (!response.ok) throw new Error(`The font ${name} isn’t available in this copy of Tooli.`);
				return new Uint8Array(await response.arrayBuffer());
			}),
		);
		status(id, 'Starting the PDF typesetter…');
		const { default: init, TypstCompilerBuilder } = await import('@myriaddreamin/typst-ts-web-compiler');
		await init({ module_or_path: wasm });
		const builder = new TypstCompilerBuilder();
		builder.set_dummy_access_model();
		for (const font of fonts) await builder.add_raw_font(font);
		return builder.build();
	})().catch((error) => {
		typst = undefined;
		throw error;
	});
	return typst;
}

/** Pandoc's log entries as sentences: "CouldNotFetchResource" with a path becomes "Could not fetch resource: logo.png". */
function describeWarning(warning: unknown): string {
	if (typeof warning === 'string') return warning;
	const w = (warning ?? {}) as Record<string, unknown>;
	if (typeof w.pretty === 'string' && w.pretty) return w.pretty.replace(/^\[WARNING\]\s*/, '');
	if (typeof w.message === 'string') return w.message;
	const type = String(w.type ?? 'Warning').replace(/([a-z])([A-Z])/g, '$1 $2');
	const detail = [w.path, w.resource, w.source, w.contents].find((v) => typeof v === 'string');
	return `${type.charAt(0)}${type.slice(1).toLowerCase()}${detail ? `: ${detail}` : ''}`;
}

const bytesOf = async (value: unknown): Promise<Uint8Array> =>
	value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new TextEncoder().encode(String(value));

async function convert(request: Request): Promise<Output> {
	const input = inputById(request.from);
	const output = outputById(request.to);
	if (!input || !output) throw new Error('Choose an input and output format.');
	const engine = await loadPandoc(request.id, request.base);
	status(request.id, 'Converting…');

	const files: Record<string, string | Blob> = {};
	let stdin: string | null = null;
	let inputFile: string | undefined;
	if ('data' in request.input) {
		inputFile = `input.${input.extensions[0] ?? 'bin'}`;
		const data = request.input.data as Uint8Array<ArrayBuffer>;
		files[inputFile] = input.binary ? new Blob([data]) : new TextDecoder().decode(data);
	} else {
		stdin = request.input.text;
	}
	const base =
		(('name' in request.input && request.input.name) || 'document').replace(/\.[^.]+$/, '') || 'document';
	const outputFile = `${base}.${output.extension}`;
	const options = pandocOptions(input, output, request.options, inputFile, outputFile);
	const result = await engine.convert(options, stdin, files);
	const warnings = ((result.warnings ?? []) as { verbosity?: string }[])
		.filter((w) => w?.verbosity !== 'INFO')
		.map(describeWarning);

	const media: Output['media'] = [];
	for (const [name, value] of Object.entries(result.mediaFiles ?? {}))
		media.push({ name, data: await bytesOf(value) });

	if (output.id === 'pdf') {
		if (!result.stdout) throw new Error(explainPandocError(result.stderr ?? '', input));
		const compiler = await loadTypst(request.id, request.base);
		status(request.id, 'Typesetting the PDF…');
		compiler.reset_shadow();
		const available = new Set(media.map((m) => m.name));
		for (const m of media) compiler.map_shadow(`/${m.name}`, m.data);
		compiler.map_shadow('/__tooli_missing_image.svg', PLACEHOLDER);
		const { source, missing } = replaceMissingImages(result.stdout, available, '/__tooli_missing_image.svg');
		if (missing.length)
			warnings.push(
				`${missing.length} image${missing.length === 1 ? '' : 's'} couldn’t be included (not in the file, or a format such as EMF that PDF export can’t draw).`,
			);
		compiler.add_source('/main.typ', source);
		let compiled: { result?: Uint8Array };
		try {
			// Diagnostics format 1 (plain text) returns { result }; errors are thrown.
			compiled = compiler.compile('/main.typ', null, 'pdf', 1);
		} catch (error) {
			const text =
				error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error);
			const message = text.match(/message: "((?:[^"\\]|\\.)*)"/)?.[1];
			throw new Error(`The PDF couldn’t be typeset${message ? `: ${message}` : '.'}`);
		}
		if (!compiled.result) throw new Error('The PDF couldn’t be typeset.');
		return { main: { name: outputFile, data: compiled.result }, media: [], warnings };
	}

	if (output.binary) {
		const file = result.files?.[outputFile];
		if (!file) throw new Error(explainPandocError(result.stderr ?? '', input));
		return { main: { name: outputFile, data: await bytesOf(file) }, media: [], warnings };
	}
	if (!result.stdout && result.stderr && /error/i.test(result.stderr))
		throw new Error(explainPandocError(result.stderr, input));
	return { main: { name: outputFile, data: result.stdout ?? '' }, media, warnings };
}

self.addEventListener('message', async (event: MessageEvent<Request>) => {
	const request = event.data;
	try {
		const result = await convert(request);
		const transfer: Transferable[] = [];
		if (result.main.data instanceof Uint8Array) transfer.push(result.main.data.buffer);
		for (const m of result.media) transfer.push(m.data.buffer);
		self.postMessage({ id: request.id, ok: true, result } satisfies Message, transfer);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const input = inputById(request.from);
		self.postMessage({
			id: request.id,
			ok: false,
			error:
				/^(Pandoc|The|This|Choose)/.test(message) || !input ? message : explainPandocError(message, input),
		} satisfies Message);
	}
});
