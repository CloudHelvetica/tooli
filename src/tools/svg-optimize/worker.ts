/**
 * Runs SVGO off the main thread: big or complex drawings can take seconds (or much longer), and
 * the page stays responsive meanwhile. The page stops a job by terminating the worker.
 */
import { optimize } from 'svgo/browser';
import { optimizeSvg, type Optimised, type SvgOptions } from './logic';

export interface Job {
	id: number;
	svg: string;
	options: SvgOptions;
	prefix: string;
}

export type JobResult = { id: number; result: Optimised } | { id: number; error: string };

self.addEventListener('message', (event: MessageEvent<Job>) => {
	const { id, svg, options, prefix } = event.data;
	let reply: JobResult;
	try {
		reply = { id, result: optimizeSvg(optimize, svg, options, prefix) };
	} catch (error) {
		reply = { id, error: error instanceof Error ? error.message : String(error) };
	}
	self.postMessage(reply);
});
