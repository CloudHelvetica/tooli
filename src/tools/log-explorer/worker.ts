/** Keeps the index of the open log off the page's thread. A newer query stops the one before. */
import { serve } from '~/lib/worker-serve';
import { LogIndex, openLog, type Query } from './engine';

export type Request =
	| { type: 'open'; file: File }
	| { type: 'query'; query: Query }
	| { type: 'rows'; from: number; count: number }
	| { type: 'entry'; index: number }
	| { type: 'export' };

let index: LogIndex | undefined;
let latestQuery = -1;

serve<Request>(async (request, id, progress) => {
	if (request.type === 'open') {
		index = undefined;
		const built = await LogIndex.build(await openLog(request.file), request.file.lastModified, progress);
		index = built.index;
		return built.summary;
	}
	if (!index) throw new Error('Open a log file first.');
	switch (request.type) {
		case 'query': {
			latestQuery = id;
			return index.query(request.query, (share) => {
				progress(share);
				return latestQuery === id;
			});
		}
		case 'rows':
			return index.rows(request.from, request.count);
		case 'entry':
			return index.entry(request.index);
		case 'export':
			return index.export();
	}
});
