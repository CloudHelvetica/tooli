/** Pure helpers for the WebSocket and MQTT client. */

/** Why an address can't be connected to from this page, or "" if it is fine. */
export function urlProblem(input: string, pageProtocol: string): string {
	const text = input.trim();
	if (!text) return 'Type the server’s address, such as wss://example.com/socket.';
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return 'That isn’t a complete address. It should look like wss://example.com/socket.';
	}
	if (url.protocol === 'http:' || url.protocol === 'https:') {
		return `WebSocket addresses start with ws:// or wss://. Try ${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}${url.pathname}${url.search}`;
	}
	if (url.protocol !== 'ws:' && url.protocol !== 'wss:')
		return 'The address must start with ws:// or wss://.';
	if (url.hash) return 'WebSocket addresses can’t contain a # part.';
	const local =
		/^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname) || url.hostname.endsWith('.localhost');
	if (url.protocol === 'ws:' && pageProtocol === 'https:' && !local) {
		return 'Browsers block unencrypted ws:// connections from a secure page, except to this computer (localhost). Use wss:// instead.';
	}
	return '';
}

/** Subprotocol names from a comma- or space-separated list. */
export function parseProtocols(input: string): string[] {
	const names = input.split(/[\s,]+/).filter(Boolean);
	for (const name of names) {
		if (!/^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/.test(name))
			throw new Error(`“${name}” isn’t a valid subprotocol name.`);
	}
	if (new Set(names).size !== names.length) throw new Error('Each subprotocol can be listed only once.');
	return names;
}

export type Encoding = 'text' | 'json' | 'hex' | 'base64';

/** The bytes (or text) to send for what was typed. Text and JSON go as text frames. */
export function encodeMessage(input: string, encoding: Encoding): string | Uint8Array {
	if (encoding === 'text') return input;
	if (encoding === 'json') {
		try {
			return JSON.stringify(JSON.parse(input));
		} catch (err) {
			throw new Error(`That isn’t valid JSON: ${(err as Error).message}`);
		}
	}
	if (encoding === 'hex') {
		const digits = input.replace(/0x/gi, '').replace(/[\s,:]/g, '');
		if (/[^0-9a-f]/i.test(digits)) throw new Error('Hex uses only 0-9 and A-F.');
		if (digits.length % 2) throw new Error('Hex bytes come in pairs of digits: one is missing.');
		const out = new Uint8Array(digits.length / 2);
		for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
		return out;
	}
	try {
		const binary = atob(input.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/'));
		return Uint8Array.from(binary, (c) => c.charCodeAt(0));
	} catch {
		throw new Error('That isn’t valid Base64.');
	}
}

export interface Shown {
	text: string;
	/** "text", "json" (pretty-printed) or "binary" (shown as hex). */
	kind: 'text' | 'json' | 'binary';
}

/** How to show a message: text as it is, JSON pretty-printed on request, anything else as hex. */
export function showPayload(data: string | Uint8Array, pretty: boolean, limit = 64 * 1024): Shown {
	let text: string | undefined;
	if (typeof data === 'string') text = data;
	else {
		try {
			text = new TextDecoder('utf-8', { fatal: true }).decode(data);
			// Control characters other than whitespace mean it only looked like text.
			if (/[\0-\x08\x0e-\x1f]/.test(text)) text = undefined;
		} catch {
			text = undefined;
		}
	}
	if (text === undefined) {
		const bytes = data as Uint8Array;
		const shown = bytes.subarray(0, Math.floor(limit / 3));
		const hex = Array.from(shown, (b) => b.toString(16).padStart(2, '0')).join(' ');
		return { kind: 'binary', text: shown.length < bytes.length ? `${hex} …` : hex };
	}
	if (pretty && /^\s*[[{]/.test(text) && text.length <= limit) {
		try {
			return { kind: 'json', text: JSON.stringify(JSON.parse(text), null, 2) };
		} catch {
			/* not JSON after all */
		}
	}
	return { kind: 'text', text: text.length > limit ? `${text.slice(0, limit)} …` : text };
}

export function byteLength(data: string | Uint8Array): number {
	return typeof data === 'string' ? new TextEncoder().encode(data).length : data.length;
}

const CLOSE_CODES: Record<number, string> = {
	1000: 'closed normally',
	1001: 'the server is going away',
	1002: 'protocol error',
	1003: 'the server can’t accept that kind of data',
	1005: 'closed without a status code',
	1006: 'the connection dropped, or the server refused it',
	1007: 'the server got data that didn’t match its type',
	1008: 'the message broke the server’s policy',
	1009: 'the message was too big',
	1010: 'the server didn’t agree to a required extension',
	1011: 'the server hit an error',
	1012: 'the server is restarting',
	1013: 'the server is overloaded; try again later',
	1015: 'the secure (TLS) handshake failed',
};

export function closeText(code: number, reason: string): string {
	const meaning =
		CLOSE_CODES[code] ?? (code >= 4000 ? 'a code defined by the application' : 'an unassigned code');
	return `Code ${code}: ${meaning}${reason ? ` — “${reason}”` : ''}`;
}

/** Clock time with milliseconds, for the log. */
export function clock(date: Date): string {
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export interface LogEntry {
	time: Date;
	direction: 'in' | 'out' | 'note' | 'error';
	text: string;
	topic?: string;
	bytes?: number;
}

/** The log as plain text, one entry per line (or block), for copying or saving. */
export function exportLog(entries: readonly LogEntry[]): string {
	const marks = { in: '←', out: '→', note: '•', error: '!' };
	return entries
		.map(
			(e) =>
				`${clock(e.time)} ${marks[e.direction]} ${e.topic !== undefined ? `[${e.topic}] ` : ''}${e.text}`,
		)
		.join('\n');
}
