/**
 * Reads and cleans documents off the page's main thread: the XML of a long document takes a second
 * or more to go through. Opened documents stay here until the page forgets them, so a change of
 * options cleans them again without reading the file anew. Requests run one at a time, in order.
 * Only summaries go back to the page, as a long document can hold hundreds of thousands of findings.
 * Browser only.
 */
import {
	cleanDocument,
	groupSummaries,
	leftovers,
	OfficeError,
	openDocument,
	type Format,
	type Group,
	type GroupSummary,
	type OfficeDocument,
} from './logic';

/** Rows sent per kind of metadata. */
const ROWS = 8;

export type Request =
	| { type: 'open'; id: number; file: File }
	| { type: 'clean'; id: number; seq: number; groups: Group[] }
	| { type: 'forget'; id: number };

export type Reply =
	| { type: 'opened'; id: number; format: Format; groups: GroupSummary[]; warnings: string[] }
	| {
			type: 'cleaned';
			id: number;
			seq: number;
			bytes: Uint8Array;
			/** Different details removed (reviewers' names apart). */
			removed: number;
			pseudonyms: [string, string][];
			/** Values of the chosen kinds that the cleaned copy still holds: should always be empty. */
			left: string[];
	  }
	| { type: 'error'; id: number; seq?: number; message: string };

const scope = self as unknown as {
	onmessage: ((event: MessageEvent<Request>) => void) | null;
	postMessage(reply: Reply, transfer?: Transferable[]): void;
};

const documents = new Map<number, OfficeDocument>();
let queue = Promise.resolve();

function message(err: unknown, fallback: string): string {
	if (err instanceof OfficeError) return err.message;
	if (err instanceof RangeError) return 'This file is too large to clean in the browser.';
	return fallback;
}

async function handle(request: Request): Promise<void> {
	if (request.type === 'forget') {
		documents.delete(request.id);
		return;
	}
	if (request.type === 'open') {
		try {
			const doc = await openDocument(new Uint8Array(await request.file.arrayBuffer()));
			documents.set(request.id, doc);
			scope.postMessage({
				type: 'opened',
				id: request.id,
				format: doc.format,
				groups: groupSummaries(doc.findings, ROWS),
				warnings: doc.warnings,
			});
		} catch (err) {
			scope.postMessage({
				type: 'error',
				id: request.id,
				message: message(err, 'This file could not be read.'),
			});
		}
		return;
	}
	const { id, seq } = request;
	const doc = documents.get(id);
	if (!doc) {
		scope.postMessage({
			type: 'error',
			id,
			seq,
			message: 'This file is no longer open. Remove it and add it again.',
		});
		return;
	}
	try {
		const groups = new Set(request.groups);
		const result = await cleanDocument(doc, groups);
		// Read the cleaned copy back, as a check that it is whole and holds none of what was removed.
		const after = await openDocument(result.bytes);
		const left = [...new Set(leftovers(after, doc.findings, groups).map((f) => f.value))];
		const removed = new Set(
			result.cleaned.filter((f) => f.group !== 'reviewers').map((f) => `${f.label}\u0000${f.value}`),
		).size;
		scope.postMessage(
			{
				type: 'cleaned',
				id,
				seq,
				bytes: result.bytes,
				removed,
				pseudonyms: result.pseudonyms,
				left,
			},
			result.bytes.buffer === doc.bytes.buffer ? [] : [result.bytes.buffer as ArrayBuffer],
		);
	} catch (err) {
		scope.postMessage({ type: 'error', id, seq, message: message(err, 'This file could not be cleaned.') });
	}
}

scope.onmessage = ({ data }) => {
	queue = queue.then(() => handle(data));
};
