const DEFAULT_PORTS: Record<string, string> = {
	'http:': '80',
	'https:': '443',
	'ftp:': '21',
	'ws:': '80',
	'wss:': '443',
};

export interface Decoded {
	text: string;
	/** The input had a broken percent-escape, so `text` is shown as-is. */
	malformed: boolean;
}

export function safeDecode(text: string, plusAsSpace = false): Decoded {
	try {
		return { text: decodeURIComponent(plusAsSpace ? text.replace(/\+/g, ' ') : text), malformed: false };
	} catch {
		return { text, malformed: true };
	}
}

export interface Param {
	key: string;
	value: string;
	/** The original `key=value` text, reused verbatim until the param is edited. */
	raw: string;
	hasEq: boolean;
	edited: boolean;
	malformed: boolean;
}

export interface Part {
	label: string;
	value: string;
	note: string;
}

export interface ParsedUrl {
	href: string;
	/** No scheme was given, so https:// was put in front. */
	assumed: boolean;
	parts: Part[];
	segments: Decoded[];
	params: Param[];
}

/** Parse a URL. Text without a scheme (or `host:port`) is read as https. */
export function parseUrl(raw: string): ParsedUrl {
	const text = raw.trim();
	if (!text) throw new Error('Enter a URL to break it down.');
	const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
	// "localhost:3000" and "example.com:8080" are hosts; "tel:911" is a scheme with a path.
	const hostPort = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+):\d+([/?#]|$)/i.test(text);
	let url: URL;
	const assumed = !hasScheme || hostPort;
	try {
		url = new URL(assumed ? `https://${text}` : text);
	} catch (err) {
		throw new Error(
			assumed
				? 'This is not a valid URL, even after adding https:// in front of it.'
				: `This is not a valid URL: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	const user = safeDecode(url.username);
	const pass = safeDecode(url.password);
	const fragment = safeDecode(url.hash);
	const defaultPort = DEFAULT_PORTS[url.protocol];
	const opaque = url.origin === 'null';
	return {
		href: url.href,
		assumed,
		parts: [
			{ label: 'Protocol', value: url.protocol, note: '' },
			{ label: 'Username', value: user.text, note: user.malformed ? 'malformed encoding' : '' },
			{ label: 'Password', value: pass.text, note: pass.malformed ? 'malformed encoding' : '' },
			{ label: 'Hostname', value: url.hostname, note: '' },
			{ label: 'Port', value: url.port, note: !url.port && defaultPort ? `default port ${defaultPort}` : '' },
			{ label: 'Path', value: url.pathname, note: '' },
			{ label: 'Query string', value: url.search, note: '' },
			{
				label: 'Fragment',
				value: url.hash,
				note:
					url.hash && !fragment.malformed && fragment.text !== url.hash ? `decoded: ${fragment.text}` : '',
			},
			{
				label: 'Origin',
				value: opaque ? '' : url.origin,
				note: opaque ? 'opaque (no origin for this scheme)' : '',
			},
		],
		segments: url.pathname
			.split('/')
			.filter((s) => s !== '')
			.map((s) => safeDecode(s)),
		params: parseQuery(url.search),
	};
}

export function parseQuery(search: string): Param[] {
	const query = search.startsWith('?') ? search.slice(1) : search;
	return query
		.split('&')
		.filter((piece) => piece !== '')
		.map((piece) => {
			const eq = piece.indexOf('=');
			const key = safeDecode(eq === -1 ? piece : piece.slice(0, eq), true);
			const value = safeDecode(eq === -1 ? '' : piece.slice(eq + 1), true);
			return {
				key: key.text,
				value: value.text,
				raw: piece,
				hasEq: eq !== -1,
				edited: false,
				malformed: key.malformed || value.malformed,
			};
		});
}

/** Untouched params keep their original encoding; edited ones are re-encoded; empty edited ones are dropped. */
export function buildQuery(params: readonly Param[]): string {
	return params
		.filter((p) => !p.edited || p.key !== '' || p.value !== '')
		.map((p) => {
			if (!p.edited) return p.raw;
			const key = encodeURIComponent(p.key);
			return p.hasEq || p.value !== '' ? `${key}=${encodeURIComponent(p.value)}` : key;
		})
		.join('&');
}

export function rebuildUrl(href: string, params: readonly Param[]): string {
	const url = new URL(href);
	const query = buildQuery(params);
	url.search = query ? `?${query}` : '';
	return url.href;
}
