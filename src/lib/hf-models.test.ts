import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelLoadError, OFFLINE_STATUS_TEXT, offlineFetch } from './hf-models';
import { MODELS, textFiles } from '~/tools/ai-chat/models';

afterEach(() => vi.unstubAllGlobals());

describe('offlineFetch', () => {
	it('passes answers through', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('ok', { status: 200 })),
		);
		const response = await offlineFetch('https://huggingface.co/x/resolve/main/config.json');
		expect(response.status).toBe(200);
	});

	it('turns a network failure into a 404, so optional files are skipped offline', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('Failed to fetch');
			}),
		);
		const response = await offlineFetch('https://huggingface.co/x/resolve/main/generation_config.json');
		expect(response.status).toBe(404);
		expect(response.statusText).toBe(OFFLINE_STATUS_TEXT);
	});

	it('still rejects when the caller cancelled', async () => {
		const controller = new AbortController();
		controller.abort();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new DOMException('Aborted', 'AbortError');
			}),
		);
		await expect(offlineFetch('https://huggingface.co/x', { signal: controller.signal })).rejects.toThrow();
	});
});

describe('modelLoadError', () => {
	it('explains a missing model differently online and offline', () => {
		const message = 'Could not locate file: "https://huggingface.co/x/resolve/main/onnx/model.onnx".';
		expect(modelLoadError(message, true)).toMatch(/could not be downloaded/);
		expect(modelLoadError(message, false)).toMatch(/offline and this model isn’t saved/);
		expect(modelLoadError('Failed to fetch', true)).toMatch(/could not be downloaded/);
	});

	it('leaves other errors alone', () => {
		expect(modelLoadError('out of memory', false)).toBeUndefined();
	});
});

describe('textFiles', () => {
	it('lists the config, tokenizer and text weights, without the picture encoder', () => {
		const files = textFiles(MODELS[0]!);
		expect(files).toContain('tokenizer.json');
		expect(files).toContain('onnx/decoder_model_merged_q4.onnx_data');
		expect(files).toContain('onnx/embed_tokens_q4.onnx');
		expect(files.some((f) => f.includes('vision'))).toBe(false);
	});
});
