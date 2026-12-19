/// <reference lib="webworker" />
/** Runs the upscaling model off the main thread, one tile at a time. */
import * as ort from 'onnxruntime-web/wasm';

export type WorkerRequest =
	| { id: number; type: 'load'; model: ArrayBuffer }
	| { id: number; type: 'run'; input: Float32Array; width: number; height: number };
export type WorkerResponse =
	{ id: number; ok: true; output?: Float32Array } | { id: number; ok: false; error: string };

ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

let session: ort.InferenceSession | null = null;

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
	const request = event.data;
	const reply = (response: WorkerResponse, transfer: Transferable[] = []) =>
		self.postMessage(response, transfer);
	try {
		if (request.type === 'load') {
			session ??= await ort.InferenceSession.create(new Uint8Array(request.model), {
				executionProviders: ['wasm'],
			});
			reply({ id: request.id, ok: true });
			return;
		}
		if (!session) throw new Error('The model isn’t loaded.');
		const tensor = new ort.Tensor('float32', request.input, [1, 3, request.height, request.width]);
		const results = await session.run({ image: tensor });
		const output = new Float32Array(results.residual!.data as Float32Array);
		reply({ id: request.id, ok: true, output }, [output.buffer]);
	} catch (error) {
		reply({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) });
	}
});
