/**
 * Encodes the GIF off the main thread, so the page stays responsive: the page sends frames as
 * RGBA pixels and this worker quantizes, dithers and compresses them with ./gif.
 */
import { GifBuilder, measureFrames, type GifSettings } from './gif';

export type ToWorker =
	| { type: 'start'; settings: GifSettings }
	| { type: 'sample'; rgba: ArrayBuffer }
	| { type: 'frame'; rgba: ArrayBuffer; delay: number }
	| { type: 'finish' }
	/** Estimate the size from pairs of neighbouring frames (flattened: a, b, a, b…). */
	| { type: 'measure'; settings: GifSettings; frames: ArrayBuffer[] };

export type FromWorker =
	| { type: 'frame-done'; size: number }
	| { type: 'done'; bytes: ArrayBuffer; frames: number }
	| { type: 'measured'; first: number; next: number }
	| { type: 'error'; message: string };

let builder: GifBuilder | null = null;

const send = (message: FromWorker, transfer: Transferable[] = []) => postMessage(message, { transfer });

addEventListener('message', (event: MessageEvent<ToWorker>) => {
	const message = event.data;
	try {
		if (message.type === 'measure') {
			const frames = message.frames.map((buffer) => new Uint8Array(buffer));
			const pairs: [Uint8Array, Uint8Array][] = [];
			for (let i = 0; i + 1 < frames.length; i += 2) pairs.push([frames[i]!, frames[i + 1]!]);
			send({ type: 'measured', ...measureFrames(message.settings, pairs) });
			return;
		}
		if (message.type === 'start') {
			builder = new GifBuilder(message.settings);
			return;
		}
		if (!builder) throw new Error('The GIF encoder was not started.');
		if (message.type === 'sample') {
			builder.addSample(new Uint8Array(message.rgba));
		} else if (message.type === 'frame') {
			builder.addFrame(new Uint8Array(message.rgba), message.delay);
			send({ type: 'frame-done', size: builder.size });
		} else if (message.type === 'finish') {
			const bytes = builder.finish();
			const frames = builder.framesWritten;
			builder = null;
			send({ type: 'done', bytes: bytes.buffer as ArrayBuffer, frames }, [bytes.buffer as ArrayBuffer]);
		}
	} catch (err) {
		builder = null;
		send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
	}
});
