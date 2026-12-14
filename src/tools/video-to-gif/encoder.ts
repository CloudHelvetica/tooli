/**
 * The page's side of the GIF worker: sends frames without letting too many queue up, reports
 * progress, and turns the worker's answers into promises. Browser only.
 */
import type { GifSettings } from './gif';
import type { FromWorker, ToWorker } from './gif.worker';

/** Frames sent but not yet encoded; more would only use memory while the worker catches up. */
const IN_FLIGHT = 3;

const spawn = () => new Worker(new URL('./gif.worker.ts', import.meta.url), { type: 'module' });

/**
 * Encode pairs of neighbouring frames in a worker of their own to see what this video's frames
 * cost (see measureFrames in ./gif). Resolves to null if it fails or `signal` aborts.
 */
export function measure(
	settings: GifSettings,
	frames: Uint8ClampedArray[],
	signal: AbortSignal,
): Promise<{ first: number; next: number } | null> {
	const worker = spawn();
	return new Promise((resolve) => {
		const done = (value: { first: number; next: number } | null) => {
			worker.terminate();
			signal.removeEventListener('abort', abort);
			resolve(value);
		};
		const abort = () => done(null);
		signal.addEventListener('abort', abort);
		worker.addEventListener('message', (event: MessageEvent<FromWorker>) =>
			done(event.data.type === 'measured' ? { first: event.data.first, next: event.data.next } : null),
		);
		worker.addEventListener('error', () => done(null));
		const buffers = frames.map((f) => f.buffer as ArrayBuffer);
		worker.postMessage({ type: 'measure', settings, frames: buffers } satisfies ToWorker, buffers);
	});
}

export class GifWorker {
	readonly #worker = spawn();
	#inFlight = 0;
	#waiting: (() => void) | null = null;
	#done: {
		resolve: (value: { bytes: Uint8Array; frames: number }) => void;
		reject: (err: Error) => void;
	} | null = null;
	#failure: Error | null = null;
	/** Called after each frame is encoded, with the bytes written so far. */
	onFrame: (size: number) => void = () => {};

	constructor(settings: GifSettings) {
		this.#worker.addEventListener('message', (event: MessageEvent<FromWorker>) => this.#receive(event.data));
		this.#worker.addEventListener('error', (event) => {
			event.preventDefault();
			this.#fail(new Error("The GIF encoder couldn't start in this browser."));
		});
		this.#post({ type: 'start', settings });
	}

	#post(message: ToWorker, transfer: Transferable[] = []): void {
		this.#worker.postMessage(message, transfer);
	}

	#receive(message: FromWorker): void {
		if (message.type === 'frame-done') {
			this.#inFlight--;
			this.onFrame(message.size);
			this.#waiting?.();
			this.#waiting = null;
		} else if (message.type === 'done') {
			this.#done?.resolve({ bytes: new Uint8Array(message.bytes), frames: message.frames });
		} else if (message.type === 'error') {
			this.#fail(new Error(message.message));
		}
	}

	#fail(err: Error): void {
		this.#failure = err;
		this.#waiting?.();
		this.#waiting = null;
		this.#done?.reject(err);
	}

	/** Pixels to choose the shared palette from (sent before the first frame). */
	sample(rgba: Uint8ClampedArray): void {
		if (this.#failure) throw this.#failure;
		this.#post({ type: 'sample', rgba: rgba.buffer as ArrayBuffer }, [rgba.buffer as ArrayBuffer]);
	}

	/** Queue a frame; waits while the worker is busy with earlier ones. */
	async frame(rgba: Uint8ClampedArray, delay: number): Promise<void> {
		while (this.#inFlight >= IN_FLIGHT && !this.#failure) {
			await new Promise<void>((resolve) => (this.#waiting = resolve));
		}
		if (this.#failure) throw this.#failure;
		this.#inFlight++;
		this.#post({ type: 'frame', rgba: rgba.buffer as ArrayBuffer, delay }, [rgba.buffer as ArrayBuffer]);
	}

	/** Finish the file once every frame is encoded. */
	finish(): Promise<{ bytes: Uint8Array; frames: number }> {
		if (this.#failure) return Promise.reject(this.#failure);
		return new Promise((resolve, reject) => {
			this.#done = { resolve, reject };
			this.#post({ type: 'finish' });
		});
	}

	/** Stop at once, throwing away the work. */
	terminate(): void {
		this.#worker.terminate();
	}
}
