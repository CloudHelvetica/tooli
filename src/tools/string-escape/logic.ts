import { escapeHtml, unescapeHtml } from '../html-entities/logic';

export type Mode = 'json' | 'js' | 'html' | 'xml' | 'csv' | 'sql' | 'regex';
export type Direction = 'escape' | 'unescape';

export const MODES: { value: Mode; label: string; hint: string }[] = [
	{
		value: 'json',
		label: 'JSON string',
		hint: 'Escapes quotes, backslashes and control characters for use inside a JSON "string". Unescape accepts the text with or without its surrounding quotes.',
	},
	{
		value: 'js',
		label: 'JavaScript string',
		hint: 'Escapes for any JavaScript quote style (\'…\', "…" or `…`), including ${ in template literals. Unescape understands \\n, \\xHH, \\uHHHH and \\u{…}.',
	},
	{
		value: 'html',
		label: 'HTML entities',
		hint: 'Escapes & < > " and \' so text is safe inside HTML. Unescape decodes named and numeric entities.',
	},
	{
		value: 'xml',
		label: 'XML',
		hint: 'Escapes the five XML special characters. Unescape only accepts the five predefined entities plus numeric ones.',
	},
	{
		value: 'csv',
		label: 'CSV field',
		hint: 'Treats the whole input as one field: quotes it when it contains a comma, quote, line break or edge spaces, and doubles inner quotes (RFC 4180).',
	},
	{
		value: 'sql',
		label: 'SQL string literal',
		hint: "Doubles single quotes for a standard SQL '…' literal. Backslashes are left alone (MySQL treats them specially unless NO_BACKSLASH_ESCAPES is set).",
	},
	{
		value: 'regex',
		label: 'Regular expression',
		hint: 'Escapes characters that have a special meaning in regular expressions so the text matches literally.',
	},
];

const hex = (n: number, width: number) => n.toString(16).toUpperCase().padStart(width, '0');

const JS_ESCAPES: Record<string, string> = {
	'\\': '\\\\',
	"'": "\\'",
	'"': '\\"',
	'`': '\\`',
	'\n': '\\n',
	'\r': '\\r',
	'\t': '\\t',
	'\b': '\\b',
	'\f': '\\f',
	'\v': '\\v',
	'${': '\\${',
	'\u2028': '\\u2028',
	'\u2029': '\\u2029',
};

function escapeJs(text: string): string {
	// Control characters are matched on purpose: they must be escaped.
	// eslint-disable-next-line no-control-regex
	return text.replace(
		/[\\'"`\u2028\u2029]|\$\{|[\x00-\x1F\x7F]/g,
		(c) => JS_ESCAPES[c] ?? `\\x${hex(c.charCodeAt(0), 2)}`,
	);
}

function unescapeJs(text: string): string {
	const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
	let out = '';
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch !== '\\') {
			out += ch;
			continue;
		}
		const at = i;
		const next = text[++i];
		const after = text[i + 1] ?? '';
		if (next === undefined) throw new Error('The input ends with a lone backslash.');
		if (next in simple) out += simple[next];
		else if (next === '0' && !/[0-9]/.test(after)) out += '\0';
		else if (/[0-9]/.test(next))
			throw new Error(`Legacy octal escape "\\${next}" at position ${at} is not supported.`);
		else if (next === 'x') {
			const h = text.slice(i + 1, i + 3);
			if (!/^[0-9a-fA-F]{2}$/.test(h))
				throw new Error(`Invalid \\x escape at position ${at}: expected 2 hex digits.`);
			out += String.fromCharCode(parseInt(h, 16));
			i += 2;
		} else if (next === 'u' && after === '{') {
			const close = text.indexOf('}', i + 2);
			const h = close === -1 ? '' : text.slice(i + 2, close);
			if (!/^[0-9a-fA-F]{1,6}$/.test(h) || parseInt(h, 16) > 0x10ffff)
				throw new Error(`Invalid \\u{…} escape at position ${at}.`);
			out += String.fromCodePoint(parseInt(h, 16));
			i = close;
		} else if (next === 'u') {
			const h = text.slice(i + 1, i + 5);
			if (!/^[0-9a-fA-F]{4}$/.test(h))
				throw new Error(`Invalid \\u escape at position ${at}: expected 4 hex digits.`);
			out += String.fromCharCode(parseInt(h, 16));
			i += 4;
		} else if (next === '\r' && after === '\n')
			i++; // line continuation
		else if (next === '\n' || next === '\r' || next === '\u2028' || next === '\u2029') {
			// line continuation: produces nothing
		} else out += next; // identity escape: \' \" \\ \` \$ …
	}
	return out;
}

function unescapeJson(text: string): string {
	const quoted = text.length >= 2 && text.startsWith('"') && text.endsWith('"');
	try {
		return JSON.parse(quoted ? text : `"${text}"`) as string;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		// Report positions relative to what the user typed (we may have added the quotes).
		const match = /position (\d+)/.exec(message);
		const where = match ? ` at position ${Math.max(0, Number(match[1]) - (quoted ? 0 : 1))}` : '';
		throw new Error(
			`Not a valid JSON string: ${message.replace(/ in JSON at position.*$/s, '').replace(/\.$/, '')}${where}.`,
		);
	}
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(text: string): string {
	const unknown = /&([A-Za-z][A-Za-z0-9]*);/.exec(text.replace(/&(amp|lt|gt|quot|apos);/g, ''));
	if (unknown)
		throw new Error(
			`Unknown XML entity "${unknown[0]}". XML only predefines &amp; &lt; &gt; &quot; and &apos;.`,
		);
	return text.replace(/&(?:#[xX][0-9a-fA-F]+|#\d+|(amp|lt|gt|quot|apos));/g, (match, name?: string) =>
		// Numeric entities decode exactly as in HTML.
		name ? (XML_ENTITIES[name] ?? match) : unescapeHtml(match),
	);
}

function unescapeCsv(text: string): string {
	if (!text.startsWith('"')) return text;
	if (text.length < 2 || !text.endsWith('"'))
		throw new Error('A quoted CSV field must end with a closing double quote.');
	const inner = text.slice(1, -1);
	if (inner.replace(/""/g, '').includes('"'))
		throw new Error('Quotes inside a quoted CSV field must be doubled ("").');
	return inner.replace(/""/g, '"');
}

function unescapeSql(text: string): string {
	const inner = text.length >= 2 && text.startsWith("'") && text.endsWith("'") ? text.slice(1, -1) : text;
	if (inner.replace(/''/g, '').includes("'"))
		throw new Error("Single quotes inside a SQL string must be doubled ('').");
	return inner.replace(/''/g, "'");
}

const IMPLEMENTATIONS: Record<Mode, Record<Direction, (text: string) => string>> = {
	json: { escape: (s) => JSON.stringify(s).slice(1, -1), unescape: unescapeJson },
	js: { escape: escapeJs, unescape: unescapeJs },
	html: { escape: (s) => escapeHtml(s), unescape: unescapeHtml },
	xml: {
		escape: (s) =>
			s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' }[c]};`),
		unescape: unescapeXml,
	},
	csv: {
		escape: (s) => (/[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s),
		unescape: unescapeCsv,
	},
	sql: { escape: (s) => s.replace(/'/g, "''"), unescape: unescapeSql },
	regex: {
		// "-" becomes \x2d rather than \- because the u and v flags reject \- outside a class.
		escape: (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/-/g, '\\x2d'),
		// One left-to-right pass, so an escaped backslash followed by "x2d" stays literal.
		unescape: (s) =>
			s.replace(/\\(x2d|[.*+?^${}()|[\]\\/-])/gi, (_, c: string) => (c.toLowerCase() === 'x2d' ? '-' : c)),
	},
};

export function convert(text: string, mode: Mode, direction: Direction): string {
	const impl = IMPLEMENTATIONS[mode];
	if (!impl) throw new Error(`Unknown format "${String(mode)}".`);
	return impl[direction](text);
}
