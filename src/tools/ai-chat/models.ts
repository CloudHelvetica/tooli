/**
 * The models the AI chat can run. Qwen3.5 (Apache-2.0) runs with Transformers.js on the GPU
 * (WebGPU) or, slowly, on the CPU; its weights are too large for this site to host, so they
 * download once from Hugging Face and stay in the browser's cache. Chrome's built-in model
 * (Gemini Nano) needs no download from us, where the browser offers it.
 *
 * Qwen3.5 mixes linear attention with a few full-attention layers, so long contexts need little
 * memory: the models accept 262,144 tokens, and the context size setting is what limits a chat.
 *
 * The weight types follow the model cards. On the CPU, the asyncify build of ONNX Runtime that
 * Transformers.js uses has no CPU kernel for the 4-bit embedding (GatherBlockQuantized), so the
 * worker loads the plain build there; see worker.ts.
 */

export type ModelId = 'qwen3.5-0.8b' | 'qwen3.5-2b' | 'qwen3.5-4b' | 'chrome';

type Dtype = 'fp32' | 'q4' | 'q4f16' | 'fp16' | 'quantized';

export interface ModelInfo {
	id: ModelId;
	label: string;
	/** One line on what it's good for. */
	detail: string;
	/** Hugging Face repository; absent for the browser's own model. */
	repo?: string;
	/** Weight types per part, on the GPU and on the CPU (absent: GPU only). */
	gpu?: Record<string, Dtype>;
	cpu?: Record<string, Dtype>;
	/** Download sizes in bytes of the language model and the picture encoder, from the repository. */
	gpuBytes?: number;
	cpuBytes?: number;
	gpuVisionBytes?: number;
	cpuVisionBytes?: number;
	/** Can look at pictures (with the picture encoder, downloaded only when turned on). */
	vision: boolean;
	/** Can think before answering (Qwen3.5's thinking mode). */
	thinking: boolean;
	/** Largest context the model accepts, in tokens. */
	maxContext: number;
}

const MB = 1e6;

export const MODELS: ModelInfo[] = [
	{
		id: 'qwen3.5-0.8b',
		label: 'Qwen3.5 0.8B',
		detail: 'Fast and small. Fine for summaries and finding things in files.',
		repo: 'onnx-community/Qwen3.5-0.8B-ONNX',
		gpu: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'fp16' },
		cpu: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'quantized' },
		gpuBytes: (163 + 485) * MB,
		cpuBytes: (163 + 485) * MB,
		gpuVisionBytes: 205 * MB,
		cpuVisionBytes: 123 * MB,
		vision: true,
		thinking: true,
		maxContext: 262_144,
	},
	{
		id: 'qwen3.5-2b',
		label: 'Qwen3.5 2B',
		detail: 'Better answers and reasoning. Best with a GPU.',
		repo: 'onnx-community/Qwen3.5-2B-ONNX',
		gpu: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'fp16' },
		cpu: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'quantized' },
		gpuBytes: (326 + 1210) * MB,
		cpuBytes: (326 + 1210) * MB,
		gpuVisionBytes: 668 * MB,
		cpuVisionBytes: 392 * MB,
		vision: true,
		thinking: true,
		maxContext: 262_144,
	},
	{
		id: 'qwen3.5-4b',
		label: 'Qwen3.5 4B',
		detail: 'The most capable. Needs a GPU with plenty of memory.',
		repo: 'onnx-community/Qwen3.5-4B-ONNX',
		gpu: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'fp16' },
		gpuBytes: (407 + 2697) * MB,
		gpuVisionBytes: 672 * MB,
		vision: true,
		thinking: true,
		maxContext: 262_144,
	},
	{
		id: 'chrome',
		label: 'Chrome’s built-in AI',
		detail: 'Gemini Nano, built into Chrome on desktop. Small context, no download from this site.',
		vision: false,
		thinking: false,
		maxContext: 9_216,
	},
];

export const model = (id: string): ModelInfo => MODELS.find((m) => m.id === id) ?? MODELS[0]!;

/**
 * Largest context on the CPU. WebAssembly has at most 4 GB of memory, and the attention cache of
 * a long prompt (about 24 KB a token for 0.8B, kept in 32-bit floats on the CPU) has to fit beside
 * the weights.
 */
export const CPU_MAX_CONTEXT = 16_384;

/** Context sizes offered, in tokens. */
export const CONTEXT_SIZES = [4096, 8192, 16_384, 32_768, 65_536, 131_072];

/**
 * The files a model needs for text chat, as paths in its repository, to check whether it is saved.
 * The GPU and the CPU use the same weights for text, so one download serves both.
 */
export function textFiles(info: ModelInfo): string[] {
	const files = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];
	for (const [part, dtype] of Object.entries(info.gpu ?? {})) {
		if (part === 'vision_encoder') continue;
		const name = dtype === 'fp32' ? part : `${part}_${dtype}`;
		files.push(`onnx/${name}.onnx`, `onnx/${name}.onnx_data`);
	}
	return files;
}
