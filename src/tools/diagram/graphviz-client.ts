/** The page's side of the Graphviz worker: loaded on first use, restarted if a layout hangs. */
import type { Engine } from './graphviz';
import type { DotRequest, DotResponse } from './graphviz-worker';

const TIMEOUT = 20_000;

let worker: Worker | undefined;
let next = 0;

function stop(): void {
	worker?.terminate();
	worker = undefined;
}

/** Lay out one diagram. Call again only after the last one has settled. */
export function renderDot(text: string, engine: Engine, dark: boolean): Promise<DotResponse> {
	worker ??= new Worker(new URL('./graphviz-worker.ts', import.meta.url), { type: 'module' });
	const current = worker;
	const request: DotRequest = { id: next++, text, engine, dark };
	return new Promise((resolve, reject) => {
		const settle = (finish: () => void) => {
			clearTimeout(timer);
			current.removeEventListener('message', onMessage);
			current.removeEventListener('error', onError);
			finish();
		};
		const onMessage = ({ data }: MessageEvent<DotResponse>) => {
			if (data.id === request.id) settle(() => resolve(data));
		};
		const onError = (event: ErrorEvent) => {
			event.preventDefault();
			stop();
			settle(() => reject(new Error('Graphviz could not start, or ran out of memory. Reload the page.')));
		};
		const timer = setTimeout(() => {
			stop();
			settle(() =>
				resolve({
					id: request.id,
					messages: [
						`The layout took longer than ${TIMEOUT / 1000} seconds and was stopped. Try another layout, such as sfdp for large graphs.`,
					],
				}),
			);
		}, TIMEOUT);
		current.addEventListener('message', onMessage);
		current.addEventListener('error', onError);
		current.postMessage(request);
	});
}
