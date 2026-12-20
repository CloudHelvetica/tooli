/// <reference lib="webworker" />
/**
 * Runs the background model off the main thread. The page sends the model's bytes once
 * (`load`), then each photo (`run`): at the model's size for the model, and at full size, which
 * comes back as the cut-out (colours cleaned up on the edge, alpha set). Replies carry the
 * request id.
 */
import * as ort from 'onnxruntime-web/wasm';
import { applyRefinement, MODEL_SIZE, normalise, prepareRefinement, toModelInput } from './logic';

export type WorkerRequest =
	| { id: number; type: 'load'; model: ArrayBuffer }
	| {
			id: number;
			type: 'run';
			small: Uint8ClampedArray<ArrayBuffer>;
			full: Uint8ClampedArray<ArrayBuffer>;
			width: number;
			height: number;
	  };
export type WorkerResponse =
	| { id: number; ok: true; cutout?: Uint8ClampedArray<ArrayBuffer> }
	| { id: number; ok: false; error: string };

// ONNX Runtime loads its WebAssembly next to this script: Vite emits it into the build, so it
// comes from our own origin, never a CDN.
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
		const input = toModelInput(request.small);
		const tensor = new ort.Tensor('float32', input, [1, 3, MODEL_SIZE, MODEL_SIZE]);
		const results = await session.run({ [session.inputNames[0]]: tensor });
		// The first output is the final, fused prediction.
		const alpha = normalise(results[session.outputNames[0]].data as Float32Array);
		for (const result of Object.values(results)) result.dispose();
		const refinement = prepareRefinement(request.small, alpha);
		applyRefinement(request.full, request.width, request.height, refinement);
		reply({ id: request.id, ok: true, cutout: request.full }, [request.full.buffer]);
	} catch (error) {
		reply({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) });
	}
});
