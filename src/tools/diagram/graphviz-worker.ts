/** Runs Graphviz (WebAssembly) off the page, so a slow layout can be stopped. */
import { instance } from '@viz-js/viz';
import { dotAttributes, type Engine } from './graphviz';

export interface DotRequest {
	id: number;
	text: string;
	engine: Engine;
	dark: boolean;
}

export interface DotResponse {
	id: number;
	svg?: string;
	/** Errors, or warnings when there is an SVG too. */
	messages: string[];
}

const graphviz = instance();

self.addEventListener('message', async (event: MessageEvent<DotRequest>) => {
	const { id, text, engine, dark } = event.data;
	const attributes = dotAttributes(dark);
	let response: DotResponse;
	try {
		const result = (await graphviz).render(text, {
			format: 'svg',
			engine,
			graphAttributes: attributes.graph,
			nodeAttributes: attributes.node,
			edgeAttributes: attributes.edge,
		});
		response = { id, svg: result.output, messages: result.errors.map((error) => error.message) };
	} catch (err) {
		response = { id, messages: [err instanceof Error ? err.message : String(err)] };
	}
	self.postMessage(response);
});
