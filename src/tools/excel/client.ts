/**
 * The page's side of the worker: `call(request)` returns a promise of the worker's answer.
 * Browser only.
 */
import type { Request } from './worker';

type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void };

export function workerClient(): <T>(request: Request, transfer?: Transferable[]) => Promise<T> {
	let worker: Worker | undefined;
	let next = 0;
	const pending = new Map<number, Pending>();

	const start = () => {
		const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
		w.addEventListener(
			'message',
			(event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
				const { id, ok, result, error } = event.data;
				const waiting = pending.get(id);
				pending.delete(id);
				if (ok) waiting?.resolve(result);
				else waiting?.reject(new Error(error));
			},
		);
		w.addEventListener('error', (event) => {
			event.preventDefault();
			// Out of memory, most likely. Start afresh next time.
			for (const waiting of pending.values()) {
				waiting.reject(new Error('The converter stopped: the file may be too large for this browser tab.'));
			}
			pending.clear();
			worker?.terminate();
			worker = undefined;
		});
		return w;
	};

	return <T>(request: Request, transfer: Transferable[] = []) =>
		new Promise<T>((resolve, reject) => {
			worker ??= start();
			const id = next++;
			pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
			worker.postMessage({ id, request }, transfer);
		});
}
