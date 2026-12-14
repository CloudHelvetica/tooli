/**
 * JSONPath as standardised in RFC 9535: parse a query, check that it is well-typed, and evaluate
 * it against a JSON value, giving every match with its normalized path.
 *
 * match() and search() take I-Regexp patterns (RFC 9485). We check a pattern against the I-Regexp
 * grammar, then run it as a JavaScript RegExp with the `u` flag, mapped as RFC 9485 describes
 * (`.` becomes [^\n\r]; match() is anchored at both ends). That is close to I-Regexp, but not a
 * formal implementation of it.
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** A syntax or type error in a query, with the 0-based position of the problem. */
export class JsonPathError extends Error {
	readonly position: number;
	constructor(message: string, position: number) {
		super(message);
		this.name = 'JsonPathError';
		this.position = position;
	}
}

// ---------------------------------------------------------------------------------------------
// Syntax tree

export interface Query {
	kind: 'query';
	absolute: boolean;
	segments: Segment[];
	/** Only name and index selectors, one per segment, no descendants: selects at most one node. */
	singular: boolean;
	at: number;
	end: number;
}
interface Segment {
	descendant: boolean;
	selectors: Selector[];
}
interface Slice {
	kind: 'slice';
	start?: number;
	end?: number;
	step?: number;
}
type Selector =
	| { kind: 'name'; name: string }
	| { kind: 'wildcard' }
	| { kind: 'index'; index: number }
	| Slice
	| { kind: 'filter'; test: Logical };

type FunctionName = 'length' | 'count' | 'match' | 'search' | 'value';
type ParamType = 'value' | 'logical' | 'nodes';
interface Literal {
	kind: 'literal';
	value: JsonValue;
	at: number;
}
interface Call {
	kind: 'call';
	name: FunctionName;
	args: Argument[];
	at: number;
}
type Comparable = Literal | Query | Call;
type Argument =
	{ as: 'value'; expr: Comparable } | { as: 'nodes'; expr: Query | Call } | { as: 'logical'; expr: Logical };
type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
type Logical =
	| { kind: 'or'; items: Logical[] }
	| { kind: 'and'; items: Logical[] }
	| { kind: 'not'; item: Logical }
	| { kind: 'test'; operand: Query | Call }
	| { kind: 'compare'; op: CompareOp; left: Comparable; right: Comparable };

const FUNCTIONS: Record<FunctionName, { params: ParamType[]; result: ParamType }> = {
	length: { params: ['value'], result: 'value' },
	count: { params: ['nodes'], result: 'value' },
	match: { params: ['value', 'value'], result: 'logical' },
	search: { params: ['value', 'value'], result: 'logical' },
	value: { params: ['nodes'], result: 'value' },
};
const isFunctionName = (name: string): name is FunctionName => Object.hasOwn(FUNCTIONS, name);

// ---------------------------------------------------------------------------------------------
// Parser

const BLANK = new Set([' ', '\t', '\n', '\r']);
const MAX_INT = 2 ** 53 - 1;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/y;
const WORD = /[a-z][a-z0-9_]*/y;
const isDigit = (c: string) => c >= '0' && c <= '9';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

class Parser {
	readonly text: string;
	pos = 0;

	constructor(text: string) {
		this.text = text;
	}

	fail(message: string, at = this.pos): never {
		throw new JsonPathError(message, at);
	}

	peek(offset = 0): string {
		return this.text.charAt(this.pos + offset);
	}

	skipBlank(): void {
		while (BLANK.has(this.peek())) this.pos++;
	}

	/** How to name the character at a position in a message. */
	describe(at = this.pos): string {
		const c = this.text.charAt(at);
		if (c === '') return 'the end of the query';
		if (c === ' ') return 'a space';
		if (c === '\t') return 'a tab';
		if (c === '\n' || c === '\r') return 'a line break';
		return `“${String.fromCodePoint(this.text.codePointAt(at)!)}”`;
	}

	/** A hint for characters people often type by mistake. */
	hint(): string {
		const c = this.peek();
		if (c === '=' && this.peek(1) !== '=') return ' To compare, use ==.';
		if (c === '&' && this.peek(1) !== '&') return ' For “and”, use &&.';
		if (c === '|' && this.peek(1) !== '|') return ' For “or”, use ||.';
		return '';
	}

	parseRoot(): Query {
		if (this.text === '') this.fail('The query is empty. A JSONPath query starts with $.', 0);
		if (this.peek() !== '$') {
			const extra = this.peek() === '@' ? ' (@ only works inside a filter)' : '';
			this.fail(`A JSONPath query starts with $, not ${this.describe()}${extra}.`);
		}
		const query = this.parseQuery();
		if (this.pos < this.text.length) {
			if (this.text.slice(this.pos).trim() === '') this.fail('Remove the space at the end of the query.');
			this.skipBlank();
			this.fail(`Unexpected ${this.describe()}. After a segment comes ., .., [ or the end of the query.`);
		}
		return query;
	}

	/** `$` or `@` followed by segments. */
	parseQuery(): Query {
		const at = this.pos;
		const absolute = this.peek() === '$';
		this.pos++;
		const segments: Segment[] = [];
		for (;;) {
			const save = this.pos;
			this.skipBlank();
			const c = this.peek();
			if (c === '.' && this.peek(1) === '.') {
				this.pos += 2;
				segments.push({ descendant: true, selectors: this.parseAfterDots(true) });
			} else if (c === '.') {
				this.pos++;
				segments.push({ descendant: false, selectors: this.parseAfterDots(false) });
			} else if (c === '[') {
				segments.push({ descendant: false, selectors: this.parseBracketed() });
			} else {
				this.pos = save;
				break;
			}
		}
		const singular = segments.every(
			(s) => !s.descendant && s.selectors.length === 1 && /^(name|index)$/.test(s.selectors[0]!.kind),
		);
		return { kind: 'query', absolute, segments, singular, at, end: this.pos };
	}

	isNameFirst(at: number): boolean {
		const cp = this.text.codePointAt(at);
		if (cp === undefined) return false;
		return (
			(cp >= 0x41 && cp <= 0x5a) ||
			(cp >= 0x61 && cp <= 0x7a) ||
			cp === 0x5f ||
			(cp >= 0x80 && cp <= 0xd7ff) ||
			(cp >= 0xe000 && cp <= 0x10ffff)
		);
	}

	parseName(): string {
		const start = this.pos;
		while (this.isNameFirst(this.pos) || isDigit(this.peek()))
			this.pos += this.text.codePointAt(this.pos)! > 0xffff ? 2 : 1;
		return this.text.slice(start, this.pos);
	}

	parseAfterDots(descendant: boolean): Selector[] {
		const dots = descendant ? '“..”' : '“.”';
		const c = this.peek();
		if (c === '*') {
			this.pos++;
			return [{ kind: 'wildcard' }];
		}
		if (descendant && c === '[') return this.parseBracketed();
		if (this.isNameFirst(this.pos)) return [{ kind: 'name', name: this.parseName() }];
		if (c === '')
			this.fail(`The query ends after ${dots}. Add a name${descendant ? ', * or [ ]' : ' or *'}.`);
		if (BLANK.has(c)) this.fail(`No space is allowed after ${dots}.`);
		if (!descendant && c === '[') this.fail('Use either $.name or $[…], not both: remove the dot before [.');
		if (c === '.') this.fail(`Too many dots. Use . for a child or .. for all descendants.`);
		if (isDigit(c) || c === '-') {
			this.fail(`A name after ${dots} can't start with ${this.describe()}. For an index, write [${c}…].`);
		}
		this.fail(
			`Expected a name or * after ${dots}, not ${this.describe()}. Names with other characters need brackets and quotes, like ['my-key'].`,
		);
	}

	parseBracketed(): Selector[] {
		const open = this.pos;
		this.pos++;
		this.skipBlank();
		if (this.peek() === ']')
			this.fail('Empty brackets. Put a name, index, slice, * or ?filter inside [ ].', open);
		const selectors: Selector[] = [];
		for (;;) {
			selectors.push(this.parseSelector());
			this.skipBlank();
			const c = this.peek();
			if (c === ',') {
				this.pos++;
				this.skipBlank();
				continue;
			}
			if (c === ']') {
				this.pos++;
				return selectors;
			}
			if (c === '') this.fail('Missing ] to close this [.', open);
			this.fail(`Expected , or ] after a selector, not ${this.describe()}.${this.hint()}`);
		}
	}

	parseSelector(): Selector {
		const c = this.peek();
		if (c === "'" || c === '"') return { kind: 'name', name: this.parseString() };
		if (c === '*') {
			this.pos++;
			return { kind: 'wildcard' };
		}
		if (c === '?') {
			this.pos++;
			this.skipBlank();
			return { kind: 'filter', test: this.parseOr() };
		}
		if (c === ':' || c === '-' || isDigit(c)) return this.parseIndexOrSlice();
		if (c === '') this.fail('The query ends inside [ ].');
		if (c === '@' || c === '$') this.fail('A filter starts with ?, as in [?@.price < 10].');
		if (this.isNameFirst(this.pos)) {
			const at = this.pos;
			const name = this.parseName();
			this.fail(`Names in brackets need quotes: ['${name}'].`, at);
		}
		this.fail(
			`Expected a quoted name, *, an index, a slice such as 1:3 or a ?filter, not ${this.describe()}.`,
		);
	}

	parseIndexOrSlice(): Selector {
		const start = this.peek() === ':' ? undefined : this.parseInt();
		const save = this.pos;
		this.skipBlank();
		if (this.peek() !== ':') {
			this.pos = save;
			if (this.peek() === '.' && isDigit(this.peek(1))) this.fail('Indexes are whole numbers.');
			return { kind: 'index', index: start! };
		}
		this.pos++;
		this.skipBlank();
		const slice: Slice = { kind: 'slice', start };
		if (this.peek() === '-' || isDigit(this.peek())) {
			slice.end = this.parseInt();
			this.skipBlank();
		}
		if (this.peek() === ':') {
			this.pos++;
			this.skipBlank();
			if (this.peek() === '-' || isDigit(this.peek())) slice.step = this.parseInt();
		}
		return slice;
	}

	parseInt(): number {
		const at = this.pos;
		const negative = this.peek() === '-';
		if (negative) this.pos++;
		if (!isDigit(this.peek())) this.fail(negative ? 'Expected a digit after -.' : 'Expected a whole number.');
		const from = this.pos;
		while (isDigit(this.peek())) this.pos++;
		const digits = this.text.slice(from, this.pos);
		if (digits.length > 1 && digits.startsWith('0')) this.fail("Whole numbers can't have leading zeros.", at);
		if (negative && digits === '0') this.fail('-0 is not a valid index or slice bound; use 0.', at);
		const value = Number(digits) * (negative ? -1 : 1);
		if (Math.abs(value) > MAX_INT) {
			this.fail(`${negative ? '-' : ''}${digits} is out of range: the limit is ±${MAX_INT}.`, at);
		}
		return value;
	}

	parseString(): string {
		const quote = this.peek();
		const open = this.pos;
		this.pos++;
		let out = '';
		for (;;) {
			if (this.pos >= this.text.length) this.fail(`Missing closing ${quote} for this string.`, open);
			const c = this.text[this.pos]!;
			const code = c.charCodeAt(0);
			if (c === quote) {
				this.pos++;
				return out;
			}
			if (c === '\\') {
				out += this.parseEscape(quote);
				continue;
			}
			if (code < 0x20) {
				this.fail('Line breaks, tabs and other control characters must be escaped in strings (\\n, \\t…).');
			}
			if (code >= 0xd800 && code <= 0xdfff) {
				const next = this.text.charCodeAt(this.pos + 1);
				if (code > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff))
					this.fail('Invalid character (a lone surrogate).');
				out += this.text.slice(this.pos, this.pos + 2);
				this.pos += 2;
				continue;
			}
			out += c;
			this.pos++;
		}
	}

	parseEscape(quote: string): string {
		const at = this.pos;
		this.pos++;
		const c = this.peek();
		const simple: Record<string, string> = {
			b: '\b',
			f: '\f',
			n: '\n',
			r: '\r',
			t: '\t',
			'/': '/',
			'\\': '\\',
		};
		if (Object.hasOwn(simple, c)) {
			this.pos++;
			return simple[c]!;
		}
		if (c === quote) {
			this.pos++;
			return c;
		}
		if (c === 'u') {
			this.pos++;
			const unit = this.parseHex4(at);
			if (unit >= 0xdc00 && unit <= 0xdfff)
				this.fail('This \\u escape is a low surrogate without a high one before it.', at);
			if (unit < 0xd800 || unit > 0xdbff) return String.fromCharCode(unit);
			const second = this.pos;
			if (this.peek() !== '\\' || this.peek(1) !== 'u') {
				this.fail('A high surrogate (\\uD800–\\uDBFF) must be followed by a low one (\\uDC00–\\uDFFF).', at);
			}
			this.pos += 2;
			const low = this.parseHex4(second);
			if (low < 0xdc00 || low > 0xdfff) {
				this.fail(
					'A high surrogate (\\uD800–\\uDBFF) must be followed by a low one (\\uDC00–\\uDFFF).',
					second,
				);
			}
			return String.fromCharCode(unit, low);
		}
		if (c === '') this.fail('The query ends after a backslash.');
		const other = quote === '"' ? "'" : '"';
		if (c === other) this.fail(`${other} needs no backslash inside ${quote}…${quote}.`, at);
		this.fail(`Invalid escape \\${c}. Use \\b \\f \\n \\r \\t \\/ \\\\ \\${quote} or \\uXXXX.`, at);
	}

	parseHex4(at: number): number {
		const hex = this.text.slice(this.pos, this.pos + 4);
		if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('\\u must be followed by four hex digits.', at);
		this.pos += 4;
		return parseInt(hex, 16);
	}

	// Filter expressions --------------------------------------------------------------------

	parseOr(): Logical {
		const items = [this.parseAnd()];
		for (;;) {
			const save = this.pos;
			this.skipBlank();
			if (!this.text.startsWith('||', this.pos)) {
				this.pos = save;
				break;
			}
			this.pos += 2;
			this.skipBlank();
			items.push(this.parseAnd());
		}
		return items.length === 1 ? items[0]! : { kind: 'or', items };
	}

	parseAnd(): Logical {
		const items = [this.parseBasic()];
		for (;;) {
			const save = this.pos;
			this.skipBlank();
			if (!this.text.startsWith('&&', this.pos)) {
				this.pos = save;
				break;
			}
			this.pos += 2;
			this.skipBlank();
			items.push(this.parseBasic());
		}
		return items.length === 1 ? items[0]! : { kind: 'and', items };
	}

	peekOp(): CompareOp | undefined {
		const two = this.text.slice(this.pos, this.pos + 2);
		if (two === '==' || two === '!=' || two === '<=' || two === '>=') return two;
		const one = this.peek();
		return one === '<' || one === '>' ? one : undefined;
	}

	/** True when a comparison operator follows (after optional blanks); doesn't move. */
	comparisonFollows(): boolean {
		const save = this.pos;
		this.skipBlank();
		const op = this.peekOp();
		this.pos = save;
		return op !== undefined;
	}

	parseBasic(): Logical {
		const at = this.pos;
		const c = this.peek();
		if (c === '!') {
			this.pos++;
			this.skipBlank();
			if (this.peek() === '(') return { kind: 'not', item: this.parseParen() };
			const operand = this.parsePrimary();
			if (operand.kind === 'literal')
				this.fail('! can only be put before a test or a bracketed expression.', at);
			if (this.comparisonFollows()) {
				this.fail('! only applies to the test right after it. To negate a comparison, write !(… == …).', at);
			}
			return { kind: 'not', item: this.test(operand) };
		}
		if (c === '(') {
			const inner = this.parseParen();
			if (this.comparisonFollows()) {
				this.fail("A bracketed expression is true or false, so it can't be compared.", at);
			}
			return inner;
		}
		const left = this.parsePrimary();
		const save = this.pos;
		this.skipBlank();
		const op = this.peekOp();
		if (!op) {
			this.pos = save;
			if (left.kind === 'literal') {
				this.fail("A literal on its own isn't a test. Compare it with ==, !=, <, <=, > or >=.", at);
			}
			return this.test(left);
		}
		this.pos += op.length;
		this.skipBlank();
		const right = this.parsePrimary();
		return { kind: 'compare', op, left: this.comparable(left), right: this.comparable(right) };
	}

	parseParen(): Logical {
		const open = this.pos;
		this.pos++;
		this.skipBlank();
		const inner = this.parseOr();
		this.skipBlank();
		if (this.peek() !== ')') {
			if (this.peek() === '') this.fail('Missing ) to close this (.', open);
			this.fail(`Expected ) not ${this.describe()}.${this.hint()}`);
		}
		this.pos++;
		return inner;
	}

	/** A query, function call or literal. */
	parsePrimary(): Comparable {
		const at = this.pos;
		const c = this.peek();
		if (c === '@' || c === '$') return this.parseQuery();
		if (c === '"' || c === "'") return { kind: 'literal', value: this.parseString(), at };
		if (c === '-' || isDigit(c)) return { kind: 'literal', value: this.parseNumber(), at };
		WORD.lastIndex = this.pos;
		const word = WORD.exec(this.text)?.[0];
		if (word) {
			const after = this.text.charAt(this.pos + word.length);
			if (after === '(') return this.parseCall(word);
			if (
				(word === 'true' || word === 'false' || word === 'null') &&
				!this.isNameFirst(this.pos + word.length)
			) {
				this.pos += word.length;
				return { kind: 'literal', value: word === 'null' ? null : word === 'true', at };
			}
			if (
				BLANK.has(after) &&
				this.text
					.slice(this.pos + word.length)
					.trimStart()
					.startsWith('(')
			) {
				this.fail('No space is allowed between a function name and its (.', this.pos + word.length);
			}
			this.fail(
				`Unknown name “${word}”. For a member of the current item write @.${word}; text needs quotes, like '${word}'.`,
			);
		}
		if (/[A-Z]/.test(c)) {
			const name = /^[A-Za-z_]\w*/.exec(this.text.slice(this.pos))![0];
			const lower = name.toLowerCase();
			if (lower === 'true' || lower === 'false' || lower === 'null') {
				this.fail(`Write ${lower} in lower case.`);
			}
			this.fail(`Unknown name “${name}”. For a member of the current item write @.${name}.`);
		}
		if (c === '') this.fail('The filter ends too soon: expected a test or a comparison.');
		this.fail(`Expected @, $, a literal or a function, not ${this.describe()}.${this.hint()}`);
	}

	parseNumber(): number {
		const at = this.pos;
		NUMBER.lastIndex = this.pos;
		const match = NUMBER.exec(this.text);
		if (!match) this.fail('Expected a number.');
		this.pos += match[0].length;
		const next = this.peek();
		if (isDigit(next)) this.fail("Numbers can't have leading zeros.", at);
		if (next === '.') this.fail('Expected digits after the decimal point.', this.pos + 1);
		if (next === 'e' || next === 'E') this.fail('Expected digits in the exponent.', this.pos + 1);
		return Number(match[0]);
	}

	parseCall(name: string): Call {
		const at = this.pos;
		if (!isFunctionName(name)) {
			this.fail(
				`Unknown function ${name}(). The functions are length(), count(), match(), search() and value().`,
			);
		}
		const { params } = FUNCTIONS[name];
		this.pos += name.length + 1;
		this.skipBlank();
		const args: Argument[] = [];
		let given = 0;
		if (this.peek() !== ')') {
			for (;;) {
				const type = params[given];
				const argument = this.parseArgument(name, type);
				if (argument) args.push(argument);
				given++;
				this.skipBlank();
				const c = this.peek();
				if (c === ',') {
					this.pos++;
					this.skipBlank();
					continue;
				}
				if (c === ')') break;
				if (c === '') this.fail(`Missing ) to close ${name}(.`, at + name.length);
				this.fail(`Expected , or ) in ${name}(), not ${this.describe()}.${this.hint()}`);
			}
		}
		this.pos++;
		if (given !== params.length) {
			this.fail(`${name}() takes ${plural(params.length, 'argument')}, not ${given}.`, at);
		}
		return { kind: 'call', name, args, at };
	}

	parseArgument(fn: FunctionName, type: ParamType | undefined): Argument | undefined {
		const at = this.pos;
		const c = this.peek();
		let raw: Comparable | Logical;
		if (c === '!' || c === '(') raw = this.parseOr();
		else {
			raw = this.parsePrimary();
			const save = this.pos;
			this.skipBlank();
			const more = this.peekOp() !== undefined || /^(&&|\|\|)/.test(this.text.slice(this.pos, this.pos + 2));
			this.pos = save;
			if (more) {
				this.pos = at;
				raw = this.parseOr();
			}
		}
		if (!type) return undefined;
		const what = (expr: Comparable | Logical) =>
			expr.kind === 'call' ? `${expr.name}() returns ${RESULT_WORDS[FUNCTIONS[expr.name].result]}` : '';
		switch (type) {
			case 'value':
				if (raw.kind === 'literal') return { as: 'value', expr: raw };
				if (raw.kind === 'query') {
					if (!raw.singular) {
						this.fail(
							`${fn}() needs a single value here, but ${this.text.slice(raw.at, raw.end)} can select several nodes. Use a singular query such as @.name or @[0].`,
							at,
						);
					}
					return { as: 'value', expr: raw };
				}
				if (raw.kind === 'call') {
					if (FUNCTIONS[raw.name].result !== 'value')
						this.fail(`${what(raw)}, but ${fn}() needs a value here.`, at);
					return { as: 'value', expr: raw };
				}
				return this.fail(`${fn}() needs a value here, not a true/false expression.`, at);
			case 'nodes':
				if (raw.kind === 'query') return { as: 'nodes', expr: raw };
				if (raw.kind === 'call' && FUNCTIONS[raw.name].result === 'nodes') return { as: 'nodes', expr: raw };
				return this.fail(`${fn}() needs a query here, such as @.items[*] or @..name.`, at);
			case 'logical':
				if (raw.kind === 'literal')
					this.fail(`${fn}() needs a true/false expression here, not a literal.`, at);
				if (raw.kind === 'query' || raw.kind === 'call') return { as: 'logical', expr: this.test(raw) };
				return { as: 'logical', expr: raw };
		}
	}

	/** A query or function used on its own as a test. */
	test(operand: Comparable): Logical {
		if (operand.kind === 'literal') this.fail("A literal on its own isn't a test.", operand.at);
		if (operand.kind === 'call' && FUNCTIONS[operand.name].result === 'value') {
			this.fail(
				`${operand.name}() returns a value, so it isn't a test on its own. Compare it instead, as in ${operand.name}(…) > 0.`,
				operand.at,
			);
		}
		return { kind: 'test', operand };
	}

	/** A side of a comparison must be a single value. */
	comparable(expr: Comparable): Comparable {
		if (expr.kind === 'query' && !expr.singular) {
			this.fail(
				`${this.text.slice(expr.at, expr.end)} can select several nodes, so it can't be compared. Use a singular query (names and indexes only), or count() or value().`,
				expr.at,
			);
		}
		if (expr.kind === 'call' && FUNCTIONS[expr.name].result !== 'value') {
			this.fail(
				`${expr.name}() returns ${RESULT_WORDS[FUNCTIONS[expr.name].result]}, so it can't be compared. Use it on its own as a test.`,
				expr.at,
			);
		}
		return expr;
	}
}

const RESULT_WORDS: Record<ParamType, string> = {
	value: 'a value',
	logical: 'true or false',
	nodes: 'nodes',
};

/** Parse and type-check a JSONPath query. Throws a JsonPathError with the position of the problem. */
export function parseJsonPath(query: string): Query {
	return new Parser(query).parseRoot();
}

// ---------------------------------------------------------------------------------------------
// Evaluation

const NOTHING = Symbol('nothing');
type Value = JsonValue | typeof NOTHING;

/** A node: a value and where it is in the document (a chain of parents and keys). */
interface Node {
	value: JsonValue;
	parent?: Node;
	key?: string | number;
	/** Cached normalized path. */
	path?: string;
}

export interface Match {
	path: string;
	value: JsonValue;
}

/** Stop runaway queries such as $..*..*..* on big documents. */
export const MAX_NODES = 1_000_000;

const isObject = (v: unknown): v is { [key: string]: JsonValue } =>
	v !== null && typeof v === 'object' && !Array.isArray(v);

class Evaluator {
	readonly root: Node;
	count = 0;

	constructor(root: JsonValue) {
		this.root = { value: root };
	}

	add(out: Node[], node: Node): void {
		if (++this.count > MAX_NODES) {
			throw new Error(
				`The query visits more than ${MAX_NODES.toLocaleString('en-GB')} nodes. Narrow it down, for example with fewer .. segments.`,
			);
		}
		out.push(node);
	}

	query(query: Query, current: Node): Node[] {
		let nodes = [query.absolute ? this.root : current];
		for (const segment of query.segments) {
			const next: Node[] = [];
			for (const node of nodes) {
				if (segment.descendant) this.descend(node, (n) => this.selectAll(segment.selectors, n, next));
				else this.selectAll(segment.selectors, node, next);
			}
			nodes = next;
		}
		return nodes;
	}

	/** The value a singular query selects, or NOTHING. */
	single(query: Query, current: Node): Value {
		let value: JsonValue = query.absolute ? this.root.value : current.value;
		for (const segment of query.segments) {
			const selector = segment.selectors[0]!;
			if (selector.kind === 'name') {
				if (!isObject(value) || !Object.hasOwn(value, selector.name)) return NOTHING;
				value = value[selector.name]!;
			} else if (selector.kind === 'index') {
				if (!Array.isArray(value)) return NOTHING;
				const i = selector.index < 0 ? value.length + selector.index : selector.index;
				if (i < 0 || i >= value.length) return NOTHING;
				value = value[i]!;
			}
		}
		return value;
	}

	/** Visit a node and all its descendants, parents before children, arrays in order. */
	descend(start: Node, visit: (node: Node) => void): void {
		const stack = [start];
		while (stack.length > 0) {
			const node = stack.pop()!;
			visit(node);
			const v = node.value;
			if (Array.isArray(v)) {
				for (let i = v.length - 1; i >= 0; i--) stack.push({ value: v[i]!, parent: node, key: i });
			} else if (isObject(v)) {
				const keys = Object.keys(v);
				for (let i = keys.length - 1; i >= 0; i--)
					stack.push({ value: v[keys[i]!]!, parent: node, key: keys[i]! });
			}
		}
	}

	selectAll(selectors: Selector[], node: Node, out: Node[]): void {
		for (const selector of selectors) this.select(selector, node, out);
	}

	select(selector: Selector, node: Node, out: Node[]): void {
		const v = node.value;
		switch (selector.kind) {
			case 'name':
				if (isObject(v) && Object.hasOwn(v, selector.name)) {
					this.add(out, { value: v[selector.name]!, parent: node, key: selector.name });
				}
				return;
			case 'wildcard':
				this.children(node, (child) => this.add(out, child));
				return;
			case 'index': {
				if (!Array.isArray(v)) return;
				const i = selector.index < 0 ? v.length + selector.index : selector.index;
				if (i >= 0 && i < v.length) this.add(out, { value: v[i]!, parent: node, key: i });
				return;
			}
			case 'slice':
				if (Array.isArray(v)) {
					for (const i of sliceIndexes(v.length, selector.start, selector.end, selector.step)) {
						this.add(out, { value: v[i]!, parent: node, key: i });
					}
				}
				return;
			case 'filter':
				this.children(node, (child) => {
					if (this.logical(selector.test, child)) this.add(out, child);
				});
		}
	}

	children(node: Node, each: (child: Node) => void): void {
		const v = node.value;
		if (Array.isArray(v)) v.forEach((value, key) => each({ value, parent: node, key }));
		else if (isObject(v)) for (const key of Object.keys(v)) each({ value: v[key]!, parent: node, key });
	}

	logical(expr: Logical, current: Node): boolean {
		switch (expr.kind) {
			case 'or':
				return expr.items.some((item) => this.logical(item, current));
			case 'and':
				return expr.items.every((item) => this.logical(item, current));
			case 'not':
				return !this.logical(expr.item, current);
			case 'test':
				if (expr.operand.kind === 'query') return this.query(expr.operand, current).length > 0;
				return truthy(this.call(expr.operand, current));
			case 'compare':
				return compare(expr.op, this.value(expr.left, current), this.value(expr.right, current));
		}
	}

	value(expr: Comparable, current: Node): Value {
		if (expr.kind === 'literal') return expr.value;
		if (expr.kind === 'query') return this.single(expr, current);
		return this.call(expr, current) as Value;
	}

	call(expr: Call, current: Node): Value | boolean | Node[] {
		const args = expr.args.map((arg) => {
			if (arg.as === 'value') return this.value(arg.expr, current);
			if (arg.as === 'logical') return this.logical(arg.expr, current);
			return arg.expr.kind === 'query'
				? this.query(arg.expr, current)
				: (this.call(arg.expr, current) as Node[]);
		});
		switch (expr.name) {
			case 'length': {
				const v = args[0];
				if (typeof v === 'string') {
					let n = 0;
					for (const _ of v) n++;
					return n;
				}
				if (Array.isArray(v)) return v.length;
				if (isObject(v)) return Object.keys(v).length;
				return NOTHING;
			}
			case 'count':
				return (args[0] as Node[]).length;
			case 'value': {
				const nodes = args[0] as Node[];
				return nodes.length === 1 ? nodes[0]!.value : NOTHING;
			}
			case 'match':
			case 'search': {
				const [text, pattern] = args;
				if (typeof text !== 'string' || typeof pattern !== 'string') return false;
				const regex = iRegexp(pattern, expr.name === 'match');
				return regex ? regex.test(text) : false;
			}
		}
	}
}

const truthy = (result: Value | boolean | Node[]): boolean =>
	Array.isArray(result) ? result.length > 0 : result === true;

/** The indexes a slice selects, per RFC 9535 section 2.3.4.2. */
export function sliceIndexes(length: number, start?: number, end?: number, step = 1): number[] {
	const out: number[] = [];
	if (step === 0) return out;
	const normalize = (i: number) => (i >= 0 ? i : length + i);
	if (step > 0) {
		const lower = Math.min(Math.max(normalize(start ?? 0), 0), length);
		const upper = Math.min(Math.max(normalize(end ?? length), 0), length);
		for (let i = lower; i < upper; i += step) out.push(i);
	} else {
		const upper = Math.min(Math.max(normalize(start ?? length - 1), -1), length - 1);
		const lower = Math.min(Math.max(end === undefined ? -1 : normalize(end), -1), length - 1);
		for (let i = upper; lower < i; i += step) out.push(i);
	}
	return out;
}

function equal(a: Value, b: Value): boolean {
	if (a === NOTHING || b === NOTHING) return a === b;
	if (a === b) return true;
	if (Array.isArray(a))
		return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]!));
	if (isObject(a)) {
		if (!isObject(b)) return false;
		const keys = Object.keys(a);
		return (
			keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k]!, b[k]!))
		);
	}
	return false;
}

/** Compare strings by Unicode code point (JavaScript's < compares UTF-16 code units). */
export function compareCodePoints(a: string, b: string): number {
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		const x = a.charCodeAt(i);
		const y = b.charCodeAt(i);
		if (x === y) continue;
		const sx = x >= 0xd800 && x <= 0xdfff;
		const sy = y >= 0xd800 && y <= 0xdfff;
		if (sx === sy) return x - y;
		return sx ? 1 : -1;
	}
	return a.length - b.length;
}

function less(a: Value, b: Value): boolean {
	if (typeof a === 'number' && typeof b === 'number') return a < b;
	if (typeof a === 'string' && typeof b === 'string') return compareCodePoints(a, b) < 0;
	return false;
}

function compare(op: CompareOp, a: Value, b: Value): boolean {
	switch (op) {
		case '==':
			return equal(a, b);
		case '!=':
			return !equal(a, b);
		case '<':
			return less(a, b);
		case '<=':
			return less(a, b) || equal(a, b);
		case '>':
			return less(b, a);
		case '>=':
			return less(b, a) || equal(a, b);
	}
}

// ---------------------------------------------------------------------------------------------
// I-Regexp (RFC 9485) to JavaScript

const CATEGORIES = new Set(
	'L Ll Lm Lo Lt Lu M Mc Me Mn N Nd Nl No P Pc Pd Pe Pf Pi Po Ps Z Zl Zp Zs S Sc Sk Sm So C Cc Cf Cn Co'.split(
		' ',
	),
);
const ESCAPABLE = new Set('()*+-.?[\\]^{|}nrt');
const regexCache = new Map<string, RegExp | null>();

/** Translate an I-Regexp into JavaScript RegExp source, or undefined if it isn't one. */
export function translateIRegexp(pattern: string): string | undefined {
	let i = 0;
	let out = '';
	const peek = () => pattern.charAt(i);

	const escape = (inClass: boolean): boolean => {
		i++; // backslash
		const c = peek();
		if (c === 'p' || c === 'P') {
			const close = pattern.indexOf('}', i);
			if (pattern[i + 1] !== '{' || close < 0) return false;
			const name = pattern.slice(i + 2, close);
			if (!CATEGORIES.has(name)) return false;
			out += `\\${c}{${name}}`;
			i = close + 1;
			return true;
		}
		if (!ESCAPABLE.has(c) || c === '') return false;
		i++;
		// JavaScript's u flag doesn't allow \- outside a class.
		out += c === '-' && !inClass ? '-' : `\\${c}`;
		return true;
	};

	const charClass = (): boolean => {
		i++; // [
		out += '[';
		if (peek() === '^') {
			out += '^';
			i++;
		}
		let first = true;
		for (;;) {
			const c = peek();
			if (c === '') return false;
			if (c === ']' && !first) {
				out += ']';
				i++;
				return true;
			}
			if (c === '-') {
				// Only allowed first or last.
				if (!first && pattern[i + 1] !== ']') return false;
				out += '\\-';
				i++;
				first = false;
				continue;
			}
			if (c === '\\' && (pattern[i + 1] === 'p' || pattern[i + 1] === 'P')) {
				if (!escape(true)) return false;
				first = false;
				continue;
			}
			if (!classChar()) return false;
			if (peek() === '-' && pattern[i + 1] !== ']') {
				out += '-';
				i++;
				if (pattern[i] === '\\' && (pattern[i + 1] === 'p' || pattern[i + 1] === 'P')) return false;
				if (!classChar()) return false;
			}
			first = false;
		}
	};

	const classChar = (): boolean => {
		const c = peek();
		if (c === '\\') return escape(true);
		if (c === '' || c === '[' || c === ']' || c === '-') return false;
		const cp = pattern.codePointAt(i)!;
		if (cp >= 0xd800 && cp <= 0xdfff) return false;
		const ch = String.fromCodePoint(cp);
		out += ch;
		i += ch.length;
		return true;
	};

	const atom = (): boolean => {
		const c = peek();
		if (c === '(') {
			i++;
			out += '(?:';
			if (!alternatives()) return false;
			if (peek() !== ')') return false;
			i++;
			out += ')';
			return true;
		}
		if (c === '.') {
			i++;
			out += '[^\\n\\r]';
			return true;
		}
		if (c === '[') return charClass();
		if (c === '\\') return escape(false);
		if ('()*+?[]{|}'.includes(c)) return false;
		const cp = pattern.codePointAt(i)!;
		if (cp >= 0xd800 && cp <= 0xdfff) return false;
		// ^ and $ pass through as anchors, as in RFC 9485's mapping to ECMAScript.
		const ch = String.fromCodePoint(cp);
		out += ch;
		i += ch.length;
		return true;
	};

	const quantifier = (): boolean => {
		const c = peek();
		if (c === '*' || c === '+' || c === '?') {
			out += c;
			i++;
			return true;
		}
		if (c !== '{') return true;
		const match = /^\{(\d+)(,(\d+)?)?\}/.exec(pattern.slice(i));
		if (!match) return false;
		if (match[3] !== undefined && Number(match[3]) < Number(match[1])) return false;
		out += match[0];
		i += match[0].length;
		return true;
	};

	const branch = (): boolean => {
		while (i < pattern.length && peek() !== '|' && peek() !== ')') {
			if (!atom() || !quantifier()) return false;
		}
		return true;
	};

	const alternatives = (): boolean => {
		if (!branch()) return false;
		while (peek() === '|') {
			i++;
			out += '|';
			if (!branch()) return false;
		}
		return true;
	};

	if (!alternatives() || i !== pattern.length) return undefined;
	return out;
}

/** Compile an I-Regexp for match() (whole string) or search() (anywhere); null if invalid. */
function iRegexp(pattern: string, whole: boolean): RegExp | null {
	const key = (whole ? 'm' : 's') + pattern;
	let regex = regexCache.get(key);
	if (regex === undefined) {
		const source = translateIRegexp(pattern);
		try {
			regex = source === undefined ? null : new RegExp(whole ? `^(?:${source})$` : source, 'u');
		} catch {
			regex = null;
		}
		if (regexCache.size > 500) regexCache.clear();
		regexCache.set(key, regex);
	}
	return regex;
}

// ---------------------------------------------------------------------------------------------
// Public API

const NAME_ESCAPES: Record<string, string> = {
	'\\': '\\\\',
	"'": "\\'",
	'\b': '\\b',
	'\f': '\\f',
	'\n': '\\n',
	'\r': '\\r',
	'\t': '\\t',
};

/** The normalized path of a node, such as $['store']['book'][0]. */
function normalizedPath(node: Node): string {
	// Build from the nearest ancestor whose path is known, caching on the way down, so matches
	// that share ancestors (and deep documents) don't rebuild the same prefix again and again.
	const pending: Node[] = [];
	let n = node;
	while (n.path === undefined && n.parent) {
		pending.push(n);
		n = n.parent;
	}
	let path = n.path ?? '$';
	for (let i = pending.length - 1; i >= 0; i--) {
		const child = pending[i]!;
		const key = child.key!;
		path +=
			typeof key === 'number'
				? `[${key}]`
				: `['${key.replace(/[\\'\x00-\x1f]/g, (c) => NAME_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}']`;
		child.path = path;
	}
	return path;
}

/** Run a query (text or parsed) against a JSON value. */
export function queryJson(query: string | Query, document: JsonValue): Match[] {
	const parsed = typeof query === 'string' ? parseJsonPath(query) : query;
	const evaluator = new Evaluator(document);
	return evaluator
		.query(parsed, evaluator.root)
		.map((node) => ({ path: normalizedPath(node), value: node.value }));
}

export type OutputMode = 'values' | 'paths' | 'both';

/** The matches as JSON: an array of values, of paths, or of { path, value } objects. */
export function formatMatches(
	matches: readonly Match[],
	mode: OutputMode,
	indent: number | string = 2,
): string {
	const data =
		mode === 'values'
			? matches.map((m) => m.value)
			: mode === 'paths'
				? matches.map((m) => m.path)
				: matches.map((m) => ({ path: m.path, value: m.value }));
	return JSON.stringify(data, null, indent);
}

/** The bookstore from RFC 9535, the classic JSONPath example. */
export const SAMPLE = `{
  "store": {
    "book": [
      {
        "category": "reference",
        "author": "Nigel Rees",
        "title": "Sayings of the Century",
        "price": 8.95
      },
      {
        "category": "fiction",
        "author": "Evelyn Waugh",
        "title": "Sword of Honour",
        "price": 12.99
      },
      {
        "category": "fiction",
        "author": "Herman Melville",
        "title": "Moby Dick",
        "isbn": "0-553-21311-3",
        "price": 8.99
      },
      {
        "category": "fiction",
        "author": "J. R. R. Tolkien",
        "title": "The Lord of the Rings",
        "isbn": "0-395-19395-8",
        "price": 22.99
      }
    ],
    "bicycle": {
      "color": "red",
      "price": 399
    }
  }
}`;

export const EXAMPLES: readonly { label: string; query: string }[] = [
	{ label: 'All authors', query: '$.store.book[*].author' },
	{ label: 'Authors anywhere', query: '$..author' },
	{ label: 'Everything in the store', query: '$.store.*' },
	{ label: 'All prices', query: '$.store..price' },
	{ label: 'Third book', query: '$..book[2]' },
	{ label: 'Last book', query: '$..book[-1]' },
	{ label: 'First two books', query: '$..book[:2]' },
	{ label: 'Books with an ISBN', query: '$..book[?@.isbn]' },
	{ label: 'Cheaper than 10', query: '$..book[?@.price < 10]' },
	{ label: 'Fiction under 20', query: "$..book[?@.category == 'fiction' && @.price < 20].title" },
	{ label: 'Regex match', query: "$..book[?match(@.author, 'J.*|H.*')].author" },
	{ label: 'Long titles', query: '$..book[?length(@.title) > 15].title' },
	{ label: 'Without an ISBN', query: '$..book[?count(@.isbn) == 0].title' },
	{ label: 'Every node', query: '$..*' },
];
