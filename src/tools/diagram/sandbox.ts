/**
 * Mermaid runs in a sandboxed frame, never in the page itself: an `<iframe sandbox="allow-scripts">`
 * has an opaque origin, so whatever a diagram's text makes Mermaid do can't reach the page, its
 * storage or its cookies. The frame's Content Security Policy allows no network requests at all —
 * no fonts, icon packs or stylesheets — and the frame gets Mermaid's code as text from the page
 * (fetched from our own origin, so the service worker can cache it) rather than loading anything.
 * The page only receives SVG text back, and shows it as an image, where scripts never run.
 */
import type { MermaidError } from './logic';

/** Nothing may be fetched; images embedded as data: URLs are the only ones a diagram can show. */
export const FRAME_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

/** Runs inside the frame: loads Mermaid from the text it is sent, then renders on request. */
const FRAME_SCRIPT = `(() => {
	const post = (message) => parent.postMessage(message, '*');
	let blocked = [];
	addEventListener('securitypolicyviolation', (event) => blocked.push(event.blockedURI));
	addEventListener('message', async (event) => {
		if (event.source !== parent) return;
		const data = event.data || {};
		if (data.type === 'load') {
			const script = document.createElement('script');
			script.textContent = data.source;
			document.head.append(script);
			post({ type: 'loaded', ok: typeof mermaid !== 'undefined' });
		} else if (data.type === 'render') {
			blocked = [];
			let result;
			try {
				mermaid.initialize(data.config);
				let diagramType;
				try {
					diagramType = mermaid.detectType(data.text, data.config);
				} catch {}
				const { svg } = await mermaid.render('diagram-' + data.id, data.text);
				result = { svg, diagramType };
			} catch (error) {
				const hash = error && error.hash;
				result = {
					error: {
						name: error && error.name,
						message: String((error && error.message) || error),
						hash: hash ? { loc: hash.loc, token: hash.token, text: hash.text, expected: hash.expected } : undefined,
					},
				};
			}
			// Policy violations are reported in a task of their own: let them arrive first.
			await new Promise((resolve) => setTimeout(resolve, 0));
			post({ type: 'rendered', id: data.id, blocked, ...result });
		}
	});
	post({ type: 'ready' });
})();`;

/** The frame's whole document, for `srcdoc`. */
export function frameDocument(): string {
	return [
		'<!doctype html><html><head><meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">`,
		'</head><body>',
		`<script>${FRAME_SCRIPT}</script>`,
		'</body></html>',
	].join('');
}

export type RenderResult = (
	| { svg: string; diagramType?: string; error?: undefined }
	| { error: MermaidError; diagramType?: string; svg?: undefined }
) & {
	/** URLs the diagram tried to load, which the frame's policy refused. */
	blocked: string[];
};

type Message =
	{ type: 'ready' } | { type: 'loaded'; ok: boolean } | ({ type: 'rendered'; id: number } & RenderResult);

export class MermaidSandbox {
	private readonly frame: HTMLIFrameElement;
	private readonly loaded: Promise<void>;
	private readonly waiting = new Map<number, (result: RenderResult) => void>();
	private nextId = 1;

	/**
	 * @param libraryUrl Mermaid's self-contained build, served from our own origin.
	 * @param onProgress Download progress from 0 to 1, when the size is known.
	 */
	constructor(libraryUrl: string, onProgress?: (fraction: number) => void) {
		const frame = document.createElement('iframe');
		frame.setAttribute('sandbox', 'allow-scripts');
		frame.setAttribute('aria-hidden', 'true');
		frame.tabIndex = -1;
		frame.title = 'Diagram renderer';
		// Mermaid measures text, so the frame needs a layout, but nobody needs to see it.
		frame.style.cssText =
			'position:fixed;left:-10000px;top:0;width:1000px;height:800px;border:0;visibility:hidden';
		this.frame = frame;

		let ready: () => void;
		let loaded: (ok: boolean) => void;
		const isReady = new Promise<void>((resolve) => (ready = resolve));
		const isLoaded = new Promise<boolean>((resolve) => (loaded = resolve));
		window.addEventListener('message', (event: MessageEvent<Message>) => {
			if (event.source !== frame.contentWindow) return;
			const data = event.data;
			if (data.type === 'ready') ready();
			else if (data.type === 'loaded') loaded(data.ok);
			else if (data.type === 'rendered') {
				const resolve = this.waiting.get(data.id);
				this.waiting.delete(data.id);
				const { diagramType, blocked = [] } = data;
				resolve?.(
					data.error ? { error: data.error, diagramType, blocked } : { svg: data.svg, diagramType, blocked },
				);
			}
		});
		frame.srcdoc = frameDocument();
		document.body.append(frame);

		this.loaded = (async () => {
			const [source] = await Promise.all([fetchText(libraryUrl, onProgress), isReady]);
			frame.contentWindow!.postMessage({ type: 'load', source }, '*');
			if (!(await isLoaded)) throw new Error('Mermaid could not start in this browser.');
		})();
	}

	/** Resolves once Mermaid is ready, or rejects if it couldn't be loaded. */
	ready(): Promise<void> {
		return this.loaded;
	}

	/** Render one diagram. Calls are answered in order, one at a time. */
	async render(text: string, config: object): Promise<RenderResult> {
		await this.loaded;
		const id = this.nextId++;
		return new Promise((resolve) => {
			this.waiting.set(id, resolve);
			this.frame.contentWindow!.postMessage({ type: 'render', id, text, config }, '*');
		});
	}
}

async function fetchText(url: string, onProgress?: (fraction: number) => void): Promise<string> {
	let response: Response;
	try {
		response = await fetch(url);
	} catch {
		throw new Error("Couldn't load Mermaid. Check your connection and reload the page.");
	}
	if (!response.ok || !response.body) throw new Error(`Couldn't load Mermaid (HTTP ${response.status}).`);
	const total = Number(response.headers.get('content-length')) || 0;
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		received += value.length;
		if (total) onProgress?.(Math.min(1, received / total));
	}
	const bytes = new Uint8Array(received);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	return new TextDecoder().decode(bytes);
}
