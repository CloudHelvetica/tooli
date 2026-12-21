/** The page's side of a worker that uses `serve` from ~/lib/worker-serve. Browser only. */
import type { Reply } from './worker-serve';

interface Waiting {
	resolve: (value: never) => void;
	reject: (reason: Error) => void;
	onProgress?: (share: number) => void;
}

export class WorkerClient<Request> {
	private worker: Worker | undefined;
	private next = 0;
	private readonly waiting = new Map<number, Waiting>();

	/** `create` starts the worker when it is first needed; `crashed` is the message if it dies. */
	constructor(
		private readonly create: () => Worker,
		private readonly crashed: string,
	) {}

	get busy(): boolean {
		return this.waiting.size > 0;
	}

	private start(): Worker {
		const worker = this.create();
		worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
			const waiting = this.waiting.get(data.id);
			if ('progress' in data) {
				waiting?.onProgress?.(data.progress);
				return;
			}
			this.waiting.delete(data.id);
			if (data.ok) waiting?.resolve(data.result as never);
			else waiting?.reject(new Error(data.error));
		});
		worker.addEventListener('error', (event) => {
			event.preventDefault();
			this.stop(this.crashed);
		});
		return worker;
	}

	/** End the worker and fail everything it was doing. The next call starts a new one. */
	stop(reason: string): void {
		this.worker?.terminate();
		this.worker = undefined;
		for (const { reject } of this.waiting.values()) reject(new Error(reason));
		this.waiting.clear();
	}

	call<T>(request: Request, onProgress?: (share: number) => void): Promise<T> {
		this.worker ??= this.start();
		const id = this.next++;
		return new Promise<T>((resolve, reject) => {
			this.waiting.set(id, { resolve: resolve as (value: never) => void, reject, onProgress });
			this.worker!.postMessage({ id, request });
		});
	}
}
