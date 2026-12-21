/**
 * Explains a JavaScript regular expression in plain English: a small parser for the pattern syntax
 * and a phrase for every piece. It expects a pattern the engine has already accepted (see
 * `buildRegex`), so it doesn't report errors.
 */

export interface Part {
	/** The piece of the pattern, exactly as typed, and where it is. */
	source: string;
	start: number;
	end: number;
	/** What it matches, e.g. "one or more digits". */
	text: string;
	/** The pieces inside a group, lookaround or list of alternatives. */
	children: Part[];
}

export interface Explanation {
	/** The whole pattern as one sentence. */
	summary: string;
	parts: Part[];
	/** What each flag changes. */
	flags: { flag: string; text: string }[];
}

/** Something that matches: "a digit" once, "digits" when repeated. */
interface Noun {
	one: string;
	/** Absent for things that are repeated as a whole, such as the text "abc" or a group. */
	many?: string;
}

interface Piece extends Noun {
	start: number;
	end: number;
	children: Part[];
	/** The characters, when it is plain text: neighbours are joined into one word. */
	literal?: string;
	/** Matches a position rather than characters (^, \b, lookarounds). */
	position?: boolean;
}

const FLAG_TEXT: Record<string, string> = {
	d: 'Also records where each group matched.',
	g: 'Finds every match, not just the first.',
	i: 'Ignores the difference between capital and small letters.',
	m: '^ and $ match at the start and end of every line.',
	s: 'The dot also matches line breaks.',
	u: 'Reads the text as whole Unicode characters, so an emoji counts as one.',
	v: 'Reads the text as whole Unicode characters, and allows set operations in [ ].',
	y: 'Matches must follow on from each other, starting at the first character.',
};

const ESCAPES: Record<string, Noun> = {
	d: { one: 'a digit (0–9)', many: 'digits (0–9)' },
	D: { one: 'a character that is not a digit', many: 'characters that are not digits' },
	w: { one: 'a letter, digit or underscore', many: 'letters, digits or underscores' },
	W: {
		one: 'a character that is not a letter, digit or underscore',
		many: 'characters that are not letters, digits or underscores',
	},
	s: {
		one: 'a whitespace character (space, tab, line break)',
		many: 'whitespace characters (space, tab, line break)',
	},
	S: { one: 'a character that is not whitespace', many: 'characters that are not whitespace' },
	t: { one: 'a tab', many: 'tabs' },
	n: { one: 'a line feed (new line)', many: 'line feeds (new lines)' },
	r: { one: 'a carriage return', many: 'carriage returns' },
	f: { one: 'a form feed', many: 'form feeds' },
	v: { one: 'a vertical tab', many: 'vertical tabs' },
	'0': { one: 'a NUL character', many: 'NUL characters' },
};

/** The same escapes inside [ ], where they are items of a list. */
const CLASS_ESCAPES: Record<string, string> = {
	d: 'a digit',
	D: 'any non-digit',
	w: 'a letter, digit or underscore',
	W: 'anything but a letter, digit or underscore',
	s: 'whitespace',
	S: 'any non-whitespace',
	t: 'a tab',
	n: 'a line feed',
	r: 'a carriage return',
	f: 'a form feed',
	v: 'a vertical tab',
	b: 'a backspace',
	'0': 'a NUL character',
};

const RANGES: Record<string, string> = {
	'a-z': 'a small letter (a–z)',
	'A-Z': 'a capital letter (A–Z)',
	'0-9': 'a digit (0–9)',
};

const UNICODE_NAMES: Record<string, string> = {
	L: 'letter',
	Letter: 'letter',
	Lu: 'capital letter',
	Uppercase_Letter: 'capital letter',
	Uppercase: 'capital letter',
	Ll: 'small letter',
	Lowercase_Letter: 'small letter',
	Lowercase: 'small letter',
	N: 'number character',
	Number: 'number character',
	Nd: 'decimal digit',
	P: 'punctuation mark',
	Punctuation: 'punctuation mark',
	S: 'symbol',
	Symbol: 'symbol',
	Sc: 'currency sign',
	Z: 'separator or space',
	Emoji: 'emoji character',
	Alphabetic: 'alphabetic character',
};

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const count = (n: number) => NUMBERS[n] ?? String(n);
const article = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

/** A character as it should be read: invisible ones by name. */
function showChar(char: string): string {
	if (char === ' ') return 'a space';
	if (char === '\t') return 'a tab';
	if (char === '\n') return 'a line feed';
	if (char === '\u00a0') return 'a non-breaking space';
	return `“${char}”`;
}

function showLiteral(text: string): string {
	return [...text].length === 1 ? showChar(text) : `the text “${text}”`;
}

function orList(items: string[]): string {
	if (items.length < 2) return items[0] ?? '';
	return `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

function quantify(noun: Noun, min: number, max: number, lazy: boolean, possessiveNote = true): string {
	const amount =
		min === 0 && max === 1
			? 'optional'
			: min === 0 && max === Infinity
				? 'zero or more'
				: max === Infinity
					? `${count(min)} or more`
					: min === max
						? `exactly ${count(min)}`
						: min === 0
							? `up to ${count(max)}`
							: `${count(min)} to ${count(max)}`;
	let text: string;
	if (amount === 'optional') text = `optionally ${noun.one}`;
	else if (noun.many) text = `${amount} ${min === 1 && max === 1 ? noun.one : noun.many}`;
	else text = `${noun.one}, repeated ${amount} time${min === 1 && max === 1 ? '' : 's'}`;
	return lazy && possessiveNote && min !== max ? `${text} (as few as possible)` : text;
}

class Parser {
	private at = 0;
	private groups = 0;
	private readonly groupTotal: number;
	private readonly unicode: boolean;
	private readonly sets: boolean;
	private readonly names: boolean;

	constructor(
		private readonly source: string,
		private readonly flags: string,
	) {
		this.unicode = /[uv]/.test(flags);
		this.sets = flags.includes('v');
		const bare = source.replace(/\\[\s\S]/g, '__').replace(/\[[^\]]*\]/g, (m) => '_'.repeat(m.length));
		this.groupTotal = bare.match(/\((?!\?)|\(\?<(?![=!])/g)?.length ?? 0;
		this.names = /\(\?<(?![=!])/.test(bare);
	}

	parse(): Part[] {
		return this.alternatives();
	}

	private peek(text: string): boolean {
		return this.source.startsWith(text, this.at);
	}

	private take(pattern: RegExp): RegExpExecArray | null {
		const sticky = new RegExp(pattern.source, 'y');
		sticky.lastIndex = this.at;
		const match = sticky.exec(this.source);
		if (match) this.at += match[0].length;
		return match;
	}

	private part(start: number, end: number, text: string, children: Part[] = []): Part {
		return { source: this.source.slice(start, end), start, end, text, children };
	}

	/** Everything up to the closing bracket: one sequence, or several separated by |. */
	private alternatives(): Part[] {
		const options: { start: number; end: number; parts: Part[] }[] = [];
		for (;;) {
			const start = this.at;
			const parts = this.sequence();
			options.push({ start, end: this.at, parts });
			if (!this.peek('|')) break;
			this.at++;
		}
		if (options.length === 1) return options[0]!.parts;
		const children = options.map(({ start, end, parts }, i) =>
			parts.length === 1
				? this.part(start, end, `Option ${i + 1}: ${parts[0]!.text}`, parts[0]!.children)
				: this.part(start, end, `Option ${i + 1}: ${sentence(parts) || 'nothing'}`, parts),
		);
		const text = `one of ${count(options.length)} options`;
		return [this.part(options[0]!.start, options.at(-1)!.end, text, children)];
	}

	private sequence(): Part[] {
		const parts: Part[] = [];
		let text: { start: number; end: number; value: string } | null = null;
		const flush = () => {
			if (text) parts.push(this.part(text.start, text.end, showLiteral(text.value)));
			text = null;
		};
		while (this.at < this.source.length && !this.peek('|') && !this.peek(')')) {
			const piece = this.atom();
			const quantifier = this.quantifier();
			if (!quantifier && piece.literal !== undefined) {
				const joined: { start: number; end: number; value: string } = text ?? {
					start: piece.start,
					end: piece.end,
					value: '',
				};
				joined.value += piece.literal;
				joined.end = piece.end;
				text = joined;
				continue;
			}
			flush();
			const phrase = quantifier
				? quantify(piece, quantifier.min, quantifier.max, quantifier.lazy)
				: piece.one;
			parts.push(this.part(piece.start, this.at, phrase, piece.children));
		}
		flush();
		return parts;
	}

	private quantifier(): { min: number; max: number; lazy: boolean } | null {
		const match = this.take(/([*+?]|\{(\d+)(?:(,)(\d*))?\})(\??)/);
		if (!match) return null;
		const [, symbol, low, comma, high, lazy] = match;
		if (symbol === '*') return { min: 0, max: Infinity, lazy: !!lazy };
		if (symbol === '+') return { min: 1, max: Infinity, lazy: !!lazy };
		if (symbol === '?') return { min: 0, max: 1, lazy: !!lazy };
		const min = Number(low);
		return { min, max: comma ? (high ? Number(high) : Infinity) : min, lazy: !!lazy };
	}

	private atom(): Piece {
		const start = this.at;
		const piece = (noun: Noun, extra: Partial<Piece> = {}): Piece => ({
			...noun,
			start,
			end: this.at,
			children: [],
			...extra,
		});
		const char = String.fromCodePoint(this.source.codePointAt(start)!);
		if (char === '(') return this.group(start);
		if (char === '[') {
			const set = this.characterClass();
			return piece(set);
		}
		if (char === '\\') return this.escape(start);
		this.at += this.unicode ? char.length : 1;
		if (char === '.')
			return piece(
				this.flags.includes('s')
					? { one: 'any character', many: 'of any character' }
					: { one: 'any character except a line break', many: 'of any character except a line break' },
			);
		const everyLine = this.flags.includes('m');
		if (char === '^')
			return piece({ one: everyLine ? 'the start of a line' : 'the start of the text' }, { position: true });
		if (char === '$')
			return piece({ one: everyLine ? 'the end of a line' : 'the end of the text' }, { position: true });
		// Without the u flag an emoji is two units, and a quantifier applies to the second. Keep it whole.
		if (!this.unicode) this.at = start + char.length;
		return piece({ one: showChar(char) }, { literal: char });
	}

	private group(start: number): Piece {
		this.at++;
		let one: string;
		let position = false;
		const named = this.take(/\?<(?![=!])([^>]*)>/);
		if (named) one = `group ${++this.groups}, named “${named[1]}”`;
		else if (this.take(/\?=/)) [one, position] = ['a position followed by', true];
		else if (this.take(/\?!/)) [one, position] = ['a position not followed by', true];
		else if (this.take(/\?<=/)) [one, position] = ['a position preceded by', true];
		else if (this.take(/\?<!/)) [one, position] = ['a position not preceded by', true];
		else {
			const modifiers = this.take(/\?([ims]*)(?:-([ims]*))?:/);
			if (!modifiers) one = `group ${++this.groups}`;
			else {
				const on = modifiers[1] ? `with flag ${[...modifiers[1]].join(', ')} on` : '';
				const off = modifiers[2] ? `with flag ${[...modifiers[2]].join(', ')} off` : '';
				one = ['a group that is not captured', [on, off].filter(Boolean).join(' and ')]
					.filter(Boolean)
					.join(', ');
			}
		}
		const children = this.alternatives();
		if (this.peek(')')) this.at++;
		if (position && children.length) {
			// A lookaround with one thing in it reads best in one line.
			one += children.length === 1 ? ` ${children[0]!.text}` : ` ${sentence(children)}`;
		} else if (!position) {
			one += children.length ? ` (${sentence(children)})` : ' (empty)';
		}
		const nested = children.length === 1 && !children[0]!.children.length ? [] : children;
		return { one, start, end: this.at, children: nested, position };
	}

	private escape(start: number): Piece {
		const piece = (noun: Noun, extra: Partial<Piece> = {}): Piece => ({
			...noun,
			start,
			end: this.at,
			children: [],
			...extra,
		});
		if (this.take(/\\b/)) return piece({ one: 'a word boundary' }, { position: true });
		if (this.take(/\\B/)) return piece({ one: 'a position inside a word or gap' }, { position: true });
		const name = this.names || this.unicode ? this.take(/\\k<([^>]*)>/) : null;
		if (name) return piece({ one: `the same text that group “${name[1]}” matched` });
		const digits = /^\\([1-9]\d*)/.exec(this.source.slice(this.at));
		if (digits && Number(digits[1]) <= this.groupTotal) {
			this.at += digits[0].length;
			return piece({ one: `the same text that group ${digits[1]} matched` });
		}
		const property = this.unicode ? this.take(/\\([pP])\{([^}]*)\}/) : null;
		if (property) {
			const noun = unicodeNoun(property[2]!);
			return piece(
				property[1] === 'p'
					? { one: article(noun), many: `of ${article(noun)}` }
					: { one: `anything but ${article(noun)}`, many: `of anything but ${article(noun)}` },
			);
		}
		const literal = this.escapedChar();
		if (literal !== null) return piece({ one: showChar(literal) }, { literal });
		const letter = this.source[this.at + 1] ?? '';
		this.at += 2;
		const known = ESCAPES[letter];
		if (known) return piece(known);
		return piece({ one: showChar(letter || '\\') }, { literal: letter || '\\' });
	}

	/** \x41, \u0041, \u{1F600}, \cA and \-escaped punctuation; null for anything else. */
	private escapedChar(): string | null {
		const pair = this.take(/\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/);
		if (pair) return String.fromCharCode(parseInt(pair[1]!, 16), parseInt(pair[2]!, 16));
		const hex = this.take(/\\x([0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})/);
		if (hex) return String.fromCharCode(parseInt((hex[1] ?? hex[2])!, 16));
		const point = this.unicode ? this.take(/\\u\{([0-9a-fA-F]+)\}/) : null;
		if (point) return String.fromCodePoint(parseInt(point[1]!, 16));
		const control = this.take(/\\c([A-Za-z])/);
		if (control) return String.fromCharCode(control[1]!.charCodeAt(0) % 32);
		const symbol = this.take(/\\([^A-Za-z0-9])/);
		if (symbol) return symbol[1]!;
		return null;
	}

	private characterClass(): Noun {
		this.at++;
		const negated = this.peek('^');
		if (negated) this.at++;
		const items: string[] = [];
		const chars: string[] = [];
		while (this.at < this.source.length && !this.peek(']')) {
			if (this.sets && this.peek('[')) {
				items.push(this.characterClass().one);
				continue;
			}
			if (this.sets && (this.peek('&&') || this.peek('--'))) {
				const both = this.peek('&&');
				this.at += 2;
				// Chars before the operator belong to its left side.
				if (chars.length) items.push(...chars.splice(0).map(showChar));
				const left = orList(items.splice(0));
				const rest = this.peek('[') ? this.characterClass().one : (this.classItem().text ?? 'nothing');
				items.push(`${left}${both ? ', if it is also ' : ', except '}${rest}`);
				continue;
			}
			const from = this.classItem();
			if (from.char !== undefined && this.peek('-') && this.source[this.at + 1] !== ']') {
				const mark = this.at;
				this.at++;
				if (!(this.sets && this.peek('-'))) {
					const to = this.classItem();
					if (to.char !== undefined) {
						items.push(
							RANGES[`${from.char}-${to.char}`] ??
								`a character from ${showChar(from.char)} to ${showChar(to.char)}`,
						);
						continue;
					}
				}
				this.at = mark;
			}
			if (from.char !== undefined) {
				if (!chars.includes(from.char)) chars.push(from.char);
			} else if (from.text) items.push(from.text);
		}
		this.at++;
		items.push(...chars.map(showChar));
		if (!items.length)
			return negated ? { one: 'any character' } : { one: 'nothing (an empty set never matches)' };
		const list = orList(items);
		if (negated) return { one: `any character except ${list}`, many: `of any character except ${list}` };
		return items.length === 1 ? { one: list, many: `of ${list}` } : { one: list, many: `of: ${list}` };
	}

	/** One item of a [ ]: a character, or a description such as "a digit". */
	private classItem(): { char?: string; text?: string } {
		if (!this.peek('\\')) {
			const char = String.fromCodePoint(this.source.codePointAt(this.at)!);
			this.at += char.length;
			return { char };
		}
		const property = this.unicode ? this.take(/\\([pP])\{([^}]*)\}/) : null;
		if (property) {
			const noun = article(unicodeNoun(property[2]!));
			return { text: property[1] === 'p' ? noun : `anything but ${noun}` };
		}
		const char = this.escapedChar();
		if (char !== null) return { char };
		const letter = this.source[this.at + 1] ?? '';
		this.at += 2;
		const text = CLASS_ESCAPES[letter];
		return text ? { text } : { char: letter };
	}
}

function unicodeNoun(name: string): string {
	const [key = '', value] = name.split('=');
	if (value && /^(sc|scx|Script|Script_Extensions)$/.test(key)) return `${value} character`;
	return UNICODE_NAMES[value ?? key] ?? `character with the Unicode property ${name}`;
}

/** The parts as one phrase: "a, then b, then c". */
function sentence(parts: Part[]): string {
	return parts.map((part) => part.text).join(', then ');
}

const MAX_SUMMARY = 6;

/** Explain a valid pattern piece by piece. */
export function explainRegex(pattern: string, flags = ''): Explanation {
	const parts = pattern === '' ? [] : new Parser(pattern, flags).parse();
	let summary = '';
	if (parts.length) {
		const shown = sentence(parts.slice(0, MAX_SUMMARY));
		const more = parts.length - MAX_SUMMARY;
		summary = `Matches ${shown}${more > 0 ? `, and ${more} more step${more === 1 ? '' : 's'}` : ''}.`;
	}
	return {
		summary,
		parts,
		flags: [...new Set(flags)].flatMap((flag) => (FLAG_TEXT[flag] ? [{ flag, text: FLAG_TEXT[flag] }] : [])),
	};
}
