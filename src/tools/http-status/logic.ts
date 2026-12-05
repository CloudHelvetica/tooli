export type StatusClass = '1xx' | '2xx' | '3xx' | '4xx' | '5xx';

export interface HttpStatus {
	code: number;
	name: string;
	/** One-line plain-English meaning. */
	description: string;
}

export const CLASSES: Record<StatusClass, string> = {
	'1xx': 'Informational',
	'2xx': 'Success',
	'3xx': 'Redirection',
	'4xx': 'Client error',
	'5xx': 'Server error',
};

export const STATUSES: readonly HttpStatus[] = [
	// 1xx — Informational
	{
		code: 100,
		name: 'Continue',
		description: 'The request headers look fine; the client should go ahead and send the body.',
	},
	{
		code: 101,
		name: 'Switching Protocols',
		description: 'The server is switching to the protocol the client asked for, such as WebSocket.',
	},
	{
		code: 102,
		name: 'Processing',
		description: 'The server has received the request and is still working on it (WebDAV).',
	},
	{
		code: 103,
		name: 'Early Hints',
		description:
			'Preliminary headers, usually so the browser can start preloading resources while the server prepares the real response.',
	},

	// 2xx — Success
	{ code: 200, name: 'OK', description: 'The request succeeded and the response contains the result.' },
	{ code: 201, name: 'Created', description: 'The request succeeded and a new resource was created.' },
	{
		code: 202,
		name: 'Accepted',
		description: 'The request was accepted for processing, but the work has not finished yet.',
	},
	{
		code: 203,
		name: 'Non-Authoritative Information',
		description: 'The request succeeded, but a proxy modified the response from the origin server.',
	},
	{ code: 204, name: 'No Content', description: 'The request succeeded and there is nothing to send back.' },
	{
		code: 205,
		name: 'Reset Content',
		description: 'The request succeeded; the client should reset the form or view that sent it.',
	},
	{
		code: 206,
		name: 'Partial Content',
		description: 'Only the requested byte range of the resource is being returned.',
	},
	{
		code: 207,
		name: 'Multi-Status',
		description: 'The body contains separate status codes for several operations (WebDAV).',
	},
	{
		code: 208,
		name: 'Already Reported',
		description: 'These members were already listed earlier in the same multi-status response (WebDAV).',
	},
	{
		code: 226,
		name: 'IM Used',
		description: 'The response is the result of applying delta encodings to the current resource.',
	},

	// 3xx — Redirection
	{
		code: 300,
		name: 'Multiple Choices',
		description: 'There are several possible responses and the client should pick one.',
	},
	{
		code: 301,
		name: 'Moved Permanently',
		description: 'The resource has a new permanent URL; update links and bookmarks.',
	},
	{
		code: 302,
		name: 'Found',
		description: 'The resource is temporarily at a different URL; keep using the original one.',
	},
	{
		code: 303,
		name: 'See Other',
		description: 'Fetch the result from another URL using GET, typically after a form POST.',
	},
	{ code: 304, name: 'Not Modified', description: 'The cached copy is still fresh, so no body is sent.' },
	{
		code: 305,
		name: 'Use Proxy',
		description: 'Deprecated: the resource must be accessed through the given proxy.',
	},
	{
		code: 307,
		name: 'Temporary Redirect',
		description: 'Temporarily at a different URL; repeat the request there with the same method and body.',
	},
	{
		code: 308,
		name: 'Permanent Redirect',
		description: 'Permanently at a new URL; repeat the request there with the same method and body.',
	},

	// 4xx — Client error
	{
		code: 400,
		name: 'Bad Request',
		description: 'The server could not understand the request because it is malformed.',
	},
	{
		code: 401,
		name: 'Unauthorized',
		description: 'Authentication is missing or invalid; log in and try again.',
	},
	{
		code: 402,
		name: 'Payment Required',
		description: 'Reserved for future use; sometimes used when payment or quota is needed.',
	},
	{
		code: 403,
		name: 'Forbidden',
		description: 'The server understood the request but you are not allowed to do this.',
	},
	{ code: 404, name: 'Not Found', description: 'Nothing exists at this URL.' },
	{
		code: 405,
		name: 'Method Not Allowed',
		description: 'The URL exists but does not support this HTTP method.',
	},
	{
		code: 406,
		name: 'Not Acceptable',
		description: 'The server cannot produce a response matching the Accept headers sent.',
	},
	{
		code: 407,
		name: 'Proxy Authentication Required',
		description: 'You must authenticate with the proxy first.',
	},
	{ code: 408, name: 'Request Timeout', description: 'The client took too long to send the request.' },
	{
		code: 409,
		name: 'Conflict',
		description: 'The request conflicts with the current state of the resource, such as an edit collision.',
	},
	{ code: 410, name: 'Gone', description: 'The resource used to exist but has been removed for good.' },
	{ code: 411, name: 'Length Required', description: 'The server insists on a Content-Length header.' },
	{
		code: 412,
		name: 'Precondition Failed',
		description: 'A condition in the request headers, such as If-Match, was not met.',
	},
	{
		code: 413,
		name: 'Content Too Large',
		description: 'The request body is bigger than the server is willing to process.',
	},
	{
		code: 414,
		name: 'URI Too Long',
		description: 'The URL is longer than the server is willing to interpret.',
	},
	{
		code: 415,
		name: 'Unsupported Media Type',
		description: 'The server does not accept the format of the request body.',
	},
	{
		code: 416,
		name: 'Range Not Satisfiable',
		description: 'The requested byte range lies outside the resource.',
	},
	{
		code: 417,
		name: 'Expectation Failed',
		description: 'The server cannot meet the requirement in the Expect header.',
	},
	{
		code: 418,
		name: "I'm a teapot",
		description: 'An April Fools joke: the server refuses to brew coffee because it is a teapot.',
	},
	{
		code: 421,
		name: 'Misdirected Request',
		description: 'The request reached a server that cannot answer for this host.',
	},
	{
		code: 422,
		name: 'Unprocessable Content',
		description: 'The request is well-formed but contains semantic errors, such as failed validation.',
	},
	{ code: 423, name: 'Locked', description: 'The resource is locked (WebDAV).' },
	{
		code: 424,
		name: 'Failed Dependency',
		description: 'The request failed because an earlier request it depends on failed (WebDAV).',
	},
	{
		code: 425,
		name: 'Too Early',
		description: 'The server will not risk processing a request that might be replayed.',
	},
	{
		code: 426,
		name: 'Upgrade Required',
		description: 'The client must switch to a different protocol, such as a newer TLS or HTTP version.',
	},
	{
		code: 428,
		name: 'Precondition Required',
		description: 'The server requires the request to be conditional, to prevent lost updates.',
	},
	{
		code: 429,
		name: 'Too Many Requests',
		description: 'You are being rate limited; slow down and retry later.',
	},
	{
		code: 431,
		name: 'Request Header Fields Too Large',
		description: 'The request headers are too large for the server to process.',
	},
	{
		code: 451,
		name: 'Unavailable For Legal Reasons',
		description: 'The resource is blocked for legal reasons, such as censorship or a court order.',
	},

	// 5xx — Server error
	{
		code: 500,
		name: 'Internal Server Error',
		description: 'Something went wrong on the server and it has no more specific answer.',
	},
	{
		code: 501,
		name: 'Not Implemented',
		description: 'The server does not support the functionality needed for this request.',
	},
	{
		code: 502,
		name: 'Bad Gateway',
		description: 'A gateway or proxy got an invalid response from the upstream server.',
	},
	{
		code: 503,
		name: 'Service Unavailable',
		description: 'The server is overloaded or down for maintenance; try again later.',
	},
	{
		code: 504,
		name: 'Gateway Timeout',
		description: 'A gateway or proxy did not get a response from the upstream server in time.',
	},
	{
		code: 505,
		name: 'HTTP Version Not Supported',
		description: 'The server does not support the HTTP version used in the request.',
	},
	{
		code: 506,
		name: 'Variant Also Negotiates',
		description: 'A server misconfiguration caused a loop in content negotiation.',
	},
	{
		code: 507,
		name: 'Insufficient Storage',
		description: 'The server has run out of space to complete the request (WebDAV).',
	},
	{
		code: 508,
		name: 'Loop Detected',
		description: 'The server found an infinite loop while processing the request (WebDAV).',
	},
	{
		code: 510,
		name: 'Not Extended',
		description: 'The request needs further extensions that the server was not given.',
	},
	{
		code: 511,
		name: 'Network Authentication Required',
		description: 'You need to sign in to the network first, as with a Wi-Fi captive portal.',
	},
];

/** The class a status code belongs to, e.g. 404 → "4xx". */
export function statusClass(code: number): StatusClass {
	if (!Number.isInteger(code) || code < 100 || code > 599) {
		throw new Error(`${code} is not a valid HTTP status code (expected 100–599).`);
	}
	return `${Math.floor(code / 100)}xx` as StatusClass;
}

/**
 * Filter the status list. Every whitespace-separated word must match the code
 * (as a prefix, with "x" as a wildcard: "4xx", "50x"), the name or the description.
 * An empty query returns everything.
 */
export function searchStatuses(query: string): HttpStatus[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return [...STATUSES];
	return STATUSES.filter((status) => {
		const code = String(status.code);
		const text = `${status.name} ${status.description}`.toLowerCase();
		return words.every((word) => {
			if (/^[1-5][\dx]{0,2}$/.test(word)) {
				return [...word].every((char, i) => char === 'x' || char === code[i]);
			}
			return code.includes(word) || text.includes(word);
		});
	});
}
