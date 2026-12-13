/**
 * Percent-encode text. `component` encodes every reserved character
 * (encodeURIComponent); otherwise URL structure such as `:/?#&=` is kept (encodeURI).
 */
export function encodeUrl(text: string, component = true): string {
	try {
		return component ? encodeURIComponent(text) : encodeURI(text);
	} catch {
		throw new Error('Input contains an unpaired surrogate and cannot be encoded as UTF-8.');
	}
}

/**
 * Decode percent-encoded text. `component` decodes every escape (decodeURIComponent);
 * otherwise escapes of structural characters such as `%2F` or `%3F` are left alone (decodeURI).
 */
export function decodeUrl(text: string, component = true): string {
	try {
		return component ? decodeURIComponent(text) : decodeURI(text);
	} catch {
		throw new Error(
			'Input contains a malformed percent-escape (a "%" not followed by valid UTF-8 hex bytes).',
		);
	}
}

export interface UrlParts {
	protocol: string;
	host: string;
	port: string;
	path: string;
	hash: string;
	/** Decoded query parameters, in order. Duplicate keys are kept. */
	params: { key: string; value: string }[];
}

/** Split an absolute URL (`scheme://…`) into its parts, or return `null` when it is not one. */
export function parseUrl(text: string): UrlParts | null {
	const trimmed = text.trim();
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return null;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	return {
		protocol: url.protocol,
		host: url.hostname,
		port: url.port,
		path: url.pathname,
		hash: url.hash,
		params: [...url.searchParams].map(([key, value]) => ({ key, value })),
	};
}
