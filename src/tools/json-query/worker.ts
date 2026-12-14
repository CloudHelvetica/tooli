/**
 * Runs queries off the main thread, so a heavy query on a big document doesn't freeze the page.
 * The worker keeps the parsed document between queries; the page sends the text only when it
 * changes.
 */
import { parseJson } from '../json/logic';
import { formatMatches, queryJson, type JsonValue, type OutputMode } from './logic';

export interface QueryRequest {
	id: number;
	/** The JSON text, when it differs from the last one sent. */
	text?: string;
	query: string;
	mode: OutputMode;
	indent: number | string;
	/** How many matches to preview, and how many characters of each. */
	previews: number;
	previewLength: number;
}

export interface QueryResponse {
	id: number;
	error?: string;
	count?: number;
	output?: string;
	previews?: { path: string; value: string }[];
}

let doc: { value?: JsonValue; error?: string } = { error: 'Paste some JSON to query.' };

self.addEventListener('message', (event: MessageEvent<QueryRequest>) => {
	const request = event.data;
	const reply = (response: Omit<QueryResponse, 'id'>) => self.postMessage({ id: request.id, ...response });
	if (request.text !== undefined) {
		try {
			doc = { value: parseJson(request.text) as JsonValue };
		} catch (err) {
			doc = { error: err instanceof Error ? err.message : String(err) };
		}
	}
	if (doc.error !== undefined) return reply({ error: doc.error });
	try {
		const matches = queryJson(request.query, doc.value!);
		const previews = matches.slice(0, request.previews).map((m) => {
			const json = JSON.stringify(m.value);
			return {
				path: m.path,
				value: json.length > request.previewLength ? `${json.slice(0, request.previewLength)}…` : json,
			};
		});
		reply({ count: matches.length, output: formatMatches(matches, request.mode, request.indent), previews });
	} catch (err) {
		reply({ error: err instanceof Error ? err.message : String(err) });
	}
});
