export interface RegexMatch {
	/** Start offset in the text (UTF-16 code units, like `String.prototype.indexOf`). */
	index: number;
	end: number;
	value: string;
	/** Numbered capture groups 1…n (`undefined` when a group did not participate). */
	groups: (string | undefined)[];
	/** Named capture groups. */
	named: Record<string, string | undefined>;
}

export interface MatchResult {
	matches: RegexMatch[];
	/** True when matching stopped at `limit` and more matches may exist. */
	truncated: boolean;
}

export interface Segment {
	text: string;
	/** Index into `matches`, or `null` for text between matches. */
	match: number | null;
}

export const MAX_MATCHES = 1000;
const FLAGS = 'dgimsuvy';

/** Compile a pattern, turning engine errors into readable messages. */
export function buildRegex(pattern: string, flags = ''): RegExp {
	const seen = new Set<string>();
	for (const flag of flags) {
		if (!FLAGS.includes(flag))
			throw new Error(`Unknown flag "${flag}". Valid flags are: ${[...FLAGS].join(' ')}.`);
		if (seen.has(flag)) throw new Error(`Flag "${flag}" is given more than once.`);
		seen.add(flag);
	}
	if (seen.has('u') && seen.has('v')) throw new Error('Flags "u" and "v" cannot be combined.');
	try {
		return new RegExp(pattern, flags);
	} catch (err) {
		// Engines prefix the message with "Invalid regular expression: /…/flags: " — keep just the reason.
		const message = err instanceof Error ? err.message : String(err);
		const reason = message.startsWith('Invalid regular expression:')
			? message.slice(message.lastIndexOf(': ') + 2)
			: message;
		throw new Error(`Invalid pattern: ${reason}`);
	}
}

/**
 * Find matches the way JavaScript would: all of them with the `g` flag, otherwise just the first.
 * An empty pattern yields no matches. Zero-length matches advance the cursor so the loop always ends.
 */
export function findMatches(pattern: string, flags: string, text: string, limit = MAX_MATCHES): MatchResult {
	const matches: RegexMatch[] = [];
	if (pattern === '') return { matches, truncated: false };
	const regex = buildRegex(pattern, flags);
	const unicode = regex.unicode || regex.unicodeSets;

	let found: RegExpExecArray | null;
	while ((found = regex.exec(text)) !== null) {
		if (matches.length >= limit) return { matches, truncated: true };
		const value = found[0];
		matches.push({
			index: found.index,
			end: found.index + value.length,
			value,
			groups: found.slice(1),
			named: { ...found.groups },
		});
		if (!regex.global) break;
		if (value === '') {
			// Step over one character (a whole code point in unicode mode) to avoid looping forever.
			const codePoint = unicode ? (text.codePointAt(regex.lastIndex) ?? 0) : 0;
			regex.lastIndex += codePoint > 0xffff ? 2 : 1;
			if (regex.lastIndex > text.length) break;
		}
	}
	return { matches, truncated: false };
}

/** Cut the text into alternating plain / matched segments for highlighting (zero-length matches are skipped). */
export function toSegments(text: string, matches: RegexMatch[]): Segment[] {
	const segments: Segment[] = [];
	let cursor = 0;
	matches.forEach((match, i) => {
		if (match.end === match.index || match.index < cursor) return;
		if (match.index > cursor) segments.push({ text: text.slice(cursor, match.index), match: null });
		segments.push({ text: match.value, match: i });
		cursor = match.end;
	});
	if (cursor < text.length) segments.push({ text: text.slice(cursor), match: null });
	return segments;
}

/** Replace matches using JavaScript replacement syntax ($1, $<name>, $&, $$ …). */
export function replaceMatches(pattern: string, flags: string, text: string, replacement: string): string {
	if (pattern === '') return text;
	return text.replace(buildRegex(pattern, flags), replacement);
}
