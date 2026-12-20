/// <reference lib="webworker" />
/**
 * OpenAI's Privacy Filter (Apache-2.0) via Transformers.js, off the main thread. The model is
 * about 800 MB, too big for this site to host, so the browser downloads it once from Hugging
 * Face and keeps it in its cache. Only the model files are fetched: the text never leaves the
 * tab. ONNX Runtime's WebAssembly comes from this site, not a CDN.
 */
import { env, pipeline, type TokenClassificationPipeline } from '@huggingface/transformers';
import { fetchFor, modelFilesSaved } from '~/lib/hf-models';
import { chunkText, entitiesFrom, spansFromPath, tokenOffsets, viterbi, type Entity } from './logic';

export const MODEL = 'openai/privacy-filter';

export type Request = {
	id: number;
	type: 'detect';
	base: string;
	text: string;
	/** Skip WebGPU, e.g. after it failed in an earlier worker. */
	cpu?: boolean;
};

export type Message =
	| { id: number; ok: true; result: { entities: Entity[]; device: string } }
	| { id: number; ok: false; error: string; device?: 'webgpu' | 'wasm' }
	| { id: number; status: string; fraction?: number };

env.allowLocalModels = false;
env.allowRemoteModels = true;

let classifier: Promise<{ pipe: TokenClassificationPipeline; device: string }> | undefined;

async function pickDevice(cpu: boolean): Promise<{ device: 'webgpu' | 'wasm'; dtype: 'q4f16' | 'q4' }> {
	const gpu = (
		navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }
	).gpu;
	try {
		const adapter = cpu ? null : await gpu?.requestAdapter();
		if (adapter) return { device: 'webgpu', dtype: adapter.features.has('shader-f16') ? 'q4f16' : 'q4' };
	} catch {
		// No usable GPU: fall back to the CPU.
	}
	return { device: 'wasm', dtype: 'q4' };
}

/** The device the model is loading on, so a failure can say which one failed. */
let loadingOn: 'webgpu' | 'wasm' | undefined;

function load(id: number, base: string, cpu: boolean) {
	classifier ??= (async () => {
		const { device, dtype } = await pickDevice(cpu);
		loadingOn = device;
		// ONNX Runtime's WebGPU build has no CPU kernel for the quantized embedding lookup
		// (GatherBlockQuantized), so the CPU needs the plain build, which does. A worker can only
		// load one of them, which is why falling back from WebGPU takes a new worker.
		const build = device === 'webgpu' ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded';
		const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
		if (onnx.wasm) {
			onnx.wasm.wasmPaths = {
				mjs: `${self.location.origin}${base}/${build}.mjs`,
				wasm: `${self.location.origin}${base}/${build}.wasm`,
			};
			onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
		}
		// A saved model loads offline even though optional files it lacks were never cached.
		env.fetch = fetchFor(await modelFilesSaved(MODEL));
		const files = new Map<string, { loaded: number; total: number }>();
		const pipe = (await pipeline('token-classification', MODEL, {
			device,
			dtype,
			progress_callback: (data: { status: string; file?: string; loaded?: number; total?: number }) => {
				if (data.status !== 'progress' || !data.file || !data.total) return;
				files.set(data.file, { loaded: data.loaded ?? 0, total: data.total });
				let loaded = 0;
				let total = 0;
				for (const file of files.values()) {
					loaded += file.loaded;
					total += file.total;
				}
				self.postMessage({
					id,
					status: `Downloading the model from Hugging Face… ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`,
					fraction: loaded / total,
				} satisfies Message);
			},
		})) as TokenClassificationPipeline;
		return { pipe, device: device === 'webgpu' ? 'GPU (WebGPU)' : 'CPU' };
	})();
	classifier.catch(() => (classifier = undefined));
	return classifier;
}

async function detect(
	id: number,
	base: string,
	text: string,
	cpu: boolean,
): Promise<{ entities: Entity[]; device: string }> {
	self.postMessage({ id, status: 'Loading the model…' } satisfies Message);
	const { pipe, device } = await load(id, base, cpu);
	const { tokenizer, model } = pipe;
	const config = model.config as unknown as { id2label: Record<string, string> };
	const labels = Object.keys(config.id2label)
		.sort((a, b) => Number(a) - Number(b))
		.map((key) => config.id2label[key]!);
	const special = new Set<number>(
		(tokenizer as unknown as { all_special_ids: number[] }).all_special_ids ?? [],
	);
	const vocab = (tokenizer as unknown as { _tokenizer: { id_to_token(id: number): string | undefined } })
		._tokenizer;

	const chunks = chunkText(text).filter((chunk) => chunk.text.trim() !== '');
	const entities: Entity[] = [];
	for (const [i, chunk] of chunks.entries()) {
		self.postMessage({
			id,
			status: `Reading on the ${device}… ${chunks.length > 1 ? `part ${i + 1} of ${chunks.length}` : ''}`,
			fraction: i / chunks.length,
		} satisfies Message);
		const inputs = tokenizer(chunk.text);
		const ids = (inputs.input_ids.tolist() as (number | bigint)[][])[0]!.map(Number);
		const output = (await model(inputs)) as {
			logits: { dims: number[]; to(type: string): { data: ArrayLike<number> } };
		};
		const [, count, width] = output.logits.dims as [number, number, number];
		const logits = output.logits.to('float32').data;
		const path = viterbi(logits, count, labels);
		// Probability of the chosen label at each token, for the confidence shown to the user.
		const scores = path.map((label, t) => {
			let sum = 0;
			for (let j = 0; j < width; j++) sum += Math.exp(logits[t * width + j]! - logits[t * width + label]!);
			return 1 / sum;
		});
		const tokens = ids.map((token) => (special.has(token) ? null : (vocab.id_to_token(token) ?? '')));
		const offsets = tokenOffsets(chunk.text, tokens);
		if (!offsets) throw new Error('The tokenizer changed the text, so the matches could not be placed.');
		entities.push(...entitiesFrom(chunk.text, spansFromPath(path, labels), offsets, scores, chunk.start));
	}
	return { entities, device };
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
	try {
		const result = await detect(data.id, data.base, data.text, data.cpu ?? false);
		self.postMessage({ id: data.id, ok: true, result } satisfies Message);
	} catch (error) {
		self.postMessage({
			id: data.id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
			device: loadingOn,
		} satisfies Message);
	}
};
