/** The page's side of the worker. Browser only. */
import { WorkerClient } from '~/lib/worker-client';
import type { Group, Query, QueryResult, Row, Summary } from './engine';
import type { Request } from './worker';

export type { Group, Query, QueryResult, Row, Summary };

export class LogClient {
	private readonly worker = new WorkerClient<Request>(
		() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
		'The log reader stopped: the file may be too large for this browser tab.',
	);

	/** Opening another file abandons whatever was being done with the last one. */
	open(file: File, onProgress: (share: number) => void): Promise<Summary> {
		if (this.worker.busy) this.worker.stop('Another file was opened.');
		return this.worker.call({ type: 'open', file }, onProgress);
	}
	/** Null when a newer query replaced this one. */
	query(query: Query, onProgress: (share: number) => void): Promise<QueryResult | null> {
		return this.worker.call({ type: 'query', query }, onProgress);
	}
	rows(from: number, count: number): Promise<Row[]> {
		return this.worker.call({ type: 'rows', from, count });
	}
	entry(index: number): Promise<{ text: string; cut: boolean; group: number }> {
		return this.worker.call({ type: 'entry', index });
	}
	export(): Promise<Blob> {
		return this.worker.call({ type: 'export' });
	}
}
