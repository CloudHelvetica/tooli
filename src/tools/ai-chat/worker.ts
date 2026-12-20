/// <reference lib="webworker" />
/**
 * Runs a Qwen3.5 model with Transformers.js, off the main thread. The weights download once from
 * Hugging Face and stay in the browser's cache (Cache Storage "transformers-cache"), so later chats
 * work offline. ONNX Runtime's WebAssembly comes from this site. Nothing the user types or attaches
 * leaves the tab: only model files are fetched.
 */
import {
	AutoProcessor,
	AutoTokenizer,
	env,
	InterruptableStoppingCriteria,
	Qwen3_5ForCausalLM,
	Qwen3_5ForConditionalGeneration,
	RawImage,
	TextStreamer,
	type PreTrainedTokenizer,
	type Processor,
} from '@huggingface/transformers';
import { fetchFor, modelFilesSaved } from '~/lib/hf-models';
import { model as modelInfo, textFiles, type ModelId } from './models';

/** A message for the chat template: text, or text with pictures. */
export type WorkerMessage = {
	role: 'system' | 'user' | 'assistant';
	content: string | ({ type: 'text'; text: string } | { type: 'image' })[];
};

export interface GenerateOptions {
	maxNewTokens: number;
	temperature: number;
	topP: number;
	thinking: boolean;
}

export type Request =
	| {
			id: number;
			type: 'load';
			model: ModelId;
			vision: boolean;
			device: 'auto' | 'webgpu' | 'wasm';
			base: string;
	  }
	| {
			id: number;
			type: 'generate';
			messages: WorkerMessage[];
			images: Blob[];
			options: GenerateOptions;
	  }
	| { id: number; type: 'stop' }
	| { id: number; type: 'unload' };

export interface Loaded {
	device: 'webgpu' | 'wasm';
	vision: boolean;
}

export interface Generated {
	text: string;
	promptTokens: number;
	newTokens: number;
	seconds: number;
	stopped: boolean;
}

export type Message =
	| { id: number; ok: true; result: unknown }
	| { id: number; ok: false; error: string }
	| { id: number; status: string; fraction?: number }
	| { id: number; delta: string; tokens: number };

env.allowLocalModels = false;
env.allowRemoteModels = true;

type GenerateFn = (args: Record<string, unknown>) => Promise<unknown>;

interface State {
	key: string;
	device: 'webgpu' | 'wasm';
	vision: boolean;
	tokenizer: PreTrainedTokenizer;
	processor?: Processor;
	model: { generate: GenerateFn; dispose(): Promise<unknown> };
}

let state: State | undefined;
let loading: Promise<State> | undefined;
let stopper: InterruptableStoppingCriteria | undefined;

const post = (message: Message) => self.postMessage(message);

async function gpuAdapter(): Promise<boolean> {
	const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
	try {
		return Boolean(await gpu?.requestAdapter());
	} catch {
		return false;
	}
}

let wasmChosen: 'webgpu' | 'wasm' | undefined;

/**
 * Point ONNX Runtime at this site's copy of its WebAssembly. The asyncify build carries WebGPU
 * but lacks the CPU kernel for 4-bit embeddings (GatherBlockQuantized), so the CPU gets the plain
 * build. ONNX Runtime initialises once per worker, so a worker sticks to its first choice.
 */
function setWasm(base: string, device: 'webgpu' | 'wasm') {
	if (wasmChosen && wasmChosen !== device) {
		throw new Error('Reload the page to switch between the GPU and the CPU.');
	}
	wasmChosen = device;
	const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
	if (!onnx.wasm) return;
	const name = device === 'webgpu' ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded';
	onnx.wasm.wasmPaths = {
		mjs: `${self.location.origin}${base}/${name}.mjs`,
		wasm: `${self.location.origin}${base}/${name}.wasm`,
	};
	onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
}

async function load(request: Extract<Request, { type: 'load' }>): Promise<Loaded> {
	const info = modelInfo(request.model);
	if (!info.repo) throw new Error('This model runs in the page, not in the worker.');
	let device: 'webgpu' | 'wasm' = request.device === 'wasm' ? 'wasm' : 'webgpu';
	if (device === 'webgpu' && !(await gpuAdapter())) {
		if (request.device === 'webgpu') throw new Error('No GPU is available to this page (WebGPU).');
		device = 'wasm';
	}
	if (device === 'wasm' && !info.cpu) {
		throw new Error(
			`${info.label} needs a GPU (WebGPU), and none is available here. Choose a smaller model.`,
		);
	}
	const key = `${info.id}|${device}|${request.vision}`;
	if (state?.key === key) return { device: state.device, vision: state.vision };
	if (loading) await loading.catch(() => undefined);
	if (state) {
		await state.model.dispose().catch(() => undefined);
		state = undefined;
	}
	setWasm(request.base, device);
	// A saved model loads offline even though optional files it lacks were never cached.
	env.fetch = fetchFor(await modelFilesSaved(info.repo, textFiles(info)));

	const dtypes = { ...(device === 'webgpu' ? info.gpu : info.cpu)! };
	if (!request.vision) delete dtypes.vision_encoder;
	const files = new Map<string, { loaded: number; total: number }>();
	const progress_callback = (data: { status: string; file?: string; loaded?: number; total?: number }) => {
		if (data.status !== 'progress' || !data.file || !data.total) return;
		files.set(data.file, { loaded: data.loaded ?? 0, total: data.total });
		let loaded = 0;
		let total = 0;
		for (const file of files.values()) {
			loaded += file.loaded;
			total += file.total;
		}
		post({
			id: request.id,
			status: `Downloading ${info.label}… ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`,
			fraction: total ? loaded / total : undefined,
		});
	};

	loading = (async (): Promise<State> => {
		post({ id: request.id, status: `Loading ${info.label}…` });
		const options = { device, dtype: dtypes, progress_callback } as Record<string, unknown>;
		let tokenizer: PreTrainedTokenizer;
		let processor: Processor | undefined;
		let model: State['model'];
		if (request.vision) {
			processor = await AutoProcessor.from_pretrained(info.repo!, { progress_callback } as never);
			tokenizer = (processor as unknown as { tokenizer: PreTrainedTokenizer }).tokenizer;
			model = (await Qwen3_5ForConditionalGeneration.from_pretrained(info.repo!, options)) as never;
		} else {
			tokenizer = await AutoTokenizer.from_pretrained(info.repo!, { progress_callback } as never);
			model = (await Qwen3_5ForCausalLM.from_pretrained(info.repo!, options)) as never;
		}
		post({ id: request.id, status: device === 'webgpu' ? 'Preparing the GPU…' : 'Warming up…' });
		// A one-token run compiles the GPU shaders now rather than on the first question.
		const warm = tokenizer('a');
		await model.generate({ ...warm, max_new_tokens: 1 });
		return { key, device, vision: request.vision, tokenizer, processor, model };
	})();
	try {
		state = await loading;
	} finally {
		loading = undefined;
	}
	return { device: state.device, vision: state.vision };
}

async function generate(request: Extract<Request, { type: 'generate' }>): Promise<Generated> {
	if (!state) throw new Error('Load a model first.');
	const { tokenizer, processor, model } = state;
	const { options } = request;
	if (request.images.length && !processor) {
		throw new Error('Turn on “Understand pictures” in the settings to ask about images.');
	}
	const templateOptions = { add_generation_prompt: true, enable_thinking: options.thinking } as never;
	let inputs: Record<string, unknown> & { input_ids: { dims: number[] } };
	if (processor) {
		const text = (
			processor as unknown as { apply_chat_template(m: unknown, o: unknown): string }
		).apply_chat_template(request.messages, templateOptions);
		const images = await Promise.all(request.images.map((blob) => RawImage.fromBlob(blob)));
		const call = processor as unknown as (t: string, i?: unknown) => Promise<typeof inputs>;
		inputs = await call(text, images.length ? images : undefined);
	} else {
		inputs = tokenizer.apply_chat_template(request.messages as never, {
			...(templateOptions as object),
			return_dict: true,
		}) as never;
	}
	const promptTokens = inputs.input_ids.dims.at(-1) ?? 0;
	stopper = new InterruptableStoppingCriteria();
	let tokens = 0;
	const started = performance.now();
	let first = 0;
	const streamer = new TextStreamer(tokenizer, {
		skip_prompt: true,
		skip_special_tokens: true,
		callback_function: (delta: string) => {
			tokens++;
			if (tokens === 1) first = performance.now();
			post({ id: request.id, delta: cleanSpecial(delta), tokens });
		},
	} as never);
	post({ id: request.id, status: `Reading ${promptTokens.toLocaleString()} tokens…` });
	const sampling =
		options.temperature > 0
			? { do_sample: true, temperature: options.temperature, top_p: options.topP, top_k: 20 }
			: { do_sample: false };
	const output = (await model.generate({
		...inputs,
		...sampling,
		repetition_penalty: 1.05,
		max_new_tokens: options.maxNewTokens,
		streamer,
		stopping_criteria: stopper,
	})) as { dims: number[]; slice(...a: unknown[]): unknown };
	const stopped = stopper.interrupted;
	stopper = undefined;
	const generated = (output as unknown as { slice(a: null, b: [number, null]): unknown }).slice(null, [
		promptTokens,
		null,
	]);
	const text = cleanSpecial(
		tokenizer.batch_decode(generated as never, { skip_special_tokens: true })[0] ?? '',
	);
	const now = performance.now();
	return {
		text,
		promptTokens,
		newTokens: output.dims.at(-1)! - promptTokens,
		seconds: (now - (first || started)) / 1000,
		stopped,
	};
}

/** Drop any end-of-turn markers left in. <think> tags stay: the page folds the reasoning with them. */
function cleanSpecial(text: string): string {
	return text.replace(/<\|(?:im_end|endoftext|im_start)\|>/g, '');
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
	if (data.type === 'stop') {
		stopper?.interrupt();
		return;
	}
	try {
		let result: unknown;
		if (data.type === 'load') result = await load(data);
		else if (data.type === 'generate') result = await generate(data);
		else if (data.type === 'unload') {
			await state?.model.dispose();
			state = undefined;
			result = true;
		}
		post({ id: data.id, ok: true, result });
	} catch (error) {
		post({ id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
	}
};
