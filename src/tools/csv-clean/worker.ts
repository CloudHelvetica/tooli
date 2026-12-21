import { serve } from '~/lib/worker-serve';
import type { DelimiterName } from './logic';
import { CsvSession, type RowFilter, type Settings } from './session';

export type Request =
	| { type: 'open'; file: File }
	| { type: 'run'; settings: Settings }
	| { type: 'rows'; filter: RowFilter; from: number; count: number }
	| { type: 'infer' }
	| { type: 'export'; delimiter: DelimiterName; header: boolean; mark: boolean }
	| { type: 'issues' };

let session: CsvSession | undefined;

serve<Request>(async (request) => {
	if (request.type === 'open') {
		session = undefined;
		session = new CsvSession(new Uint8Array(await request.file.arrayBuffer()));
		return null;
	}
	if (!session) throw new Error('Open a CSV file first.');
	switch (request.type) {
		case 'run':
			return session.run(request.settings);
		case 'rows':
			return session.rows(request.filter, request.from, request.count);
		case 'infer':
			return session.infer();
		case 'export':
			return session.export(request.delimiter, request);
		case 'issues':
			return session.exportIssues();
	}
});
