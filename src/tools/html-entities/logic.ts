const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};

/** Common named entities (names are case-sensitive, as in HTML). */
export const NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	copy: '©',
	reg: '®',
	trade: '™',
	euro: '€',
	pound: '£',
	yen: '¥',
	cent: '¢',
	sect: '§',
	para: '¶',
	deg: '°',
	plusmn: '±',
	times: '×',
	divide: '÷',
	micro: 'µ',
	middot: '·',
	bull: '•',
	hellip: '…',
	ndash: '–',
	mdash: '—',
	lsquo: '‘',
	rsquo: '’',
	sbquo: '‚',
	ldquo: '“',
	rdquo: '”',
	bdquo: '„',
	laquo: '«',
	raquo: '»',
	larr: '←',
	rarr: '→',
	uarr: '↑',
	darr: '↓',
	harr: '↔',
	frac12: '½',
	frac14: '¼',
	frac34: '¾',
	iexcl: '¡',
	iquest: '¿',
	infin: '∞',
	ne: '≠',
	le: '≤',
	ge: '≥',
	asymp: '≈',
	dagger: '†',
	hearts: '♥',
};

/**
 * Escape `& < > " '`. With `nonAscii`, every character outside printable ASCII
 * is also written as a decimal numeric entity (astral characters as one entity).
 */
export function escapeHtml(text: string, nonAscii = false): string {
	let out = '';
	for (const char of text) {
		const escaped = ESCAPES[char];
		const code = char.codePointAt(0) ?? 0;
		if (escaped) out += escaped;
		else if (nonAscii && code > 0x7e) out += `&#${code};`;
		else out += char;
	}
	return out;
}

function fromCodePoint(code: number): string {
	// Mirror the HTML parser: NUL, surrogates and out-of-range values become U+FFFD.
	if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
		return '�';
	return String.fromCodePoint(code);
}

/**
 * Replace named (`&amp;`), decimal (`&#38;`) and hex (`&#x26;`) entities with their
 * characters. Unknown named entities are left untouched. Decodes a single level only.
 */
export function unescapeHtml(text: string): string {
	return text.replace(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]*));/g, (match, hex, dec, name) => {
		if (hex !== undefined) return fromCodePoint(Number.parseInt(hex, 16));
		if (dec !== undefined) return fromCodePoint(Number.parseInt(dec, 10));
		return Object.hasOwn(NAMED_ENTITIES, name) ? (NAMED_ENTITIES[name] ?? match) : match;
	});
}
