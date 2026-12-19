/// <reference lib="webworker" />
/** Traces off the main thread: tracing a large image takes seconds. */
import { trace, type Pixels, type TraceOptions } from './logic';

export type TraceRequest = { id: number; image: Pixels; options: TraceOptions };
export type TraceResponse = { id: number; ok: true; svg: string } | { id: number; ok: false; error: string };

self.addEventListener('message', (event: MessageEvent<TraceRequest>) => {
	const { id, image, options } = event.data;
	try {
		self.postMessage({ id, ok: true, svg: trace(image, options) } satisfies TraceResponse);
	} catch (error) {
		self.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		} satisfies TraceResponse);
	}
});
