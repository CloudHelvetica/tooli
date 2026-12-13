export type Indent = '2' | '4' | 'tab' | 'min';

export interface FormatOptions {
	indent?: Indent;
	sortKeys?: boolean;
}

export interface JsonStats {
	/** UTF-8 size of the text in bytes. */
	bytes: number;
	/** Total number of object keys, at every level. */
	keys: number;
	/** Nesting depth: 0 for a scalar, 1 for a flat object or array. */
	depth: number;
}

export const SAMPLE =
	'{"name":"tooli","tags":["fast","private"],"stars":128,"meta":{"license":"MIT","active":true}}';

/** Turn a 0-based character offset into a 1-based line/column pair. */
function locate(text: string, position: number): { line: number; column: number } {
	const before = text.slice(0, position);
	const line = before.split('\n').length;
	const column = position - before.lastIndexOf('\n');
	return { line, column };
}

interface Located {
	message: string;
	position: number;
}

/**
 * Strict JSON scanner used only to explain a failure: returns the first
 * problem and where it is. Engines word (and locate) errors differently, and
 * V8 gives no position at all for "Unexpected token", so we find it ourselves.
 */
function findError(text: string): Located | undefined {
	let i = 0;
	const fail = (message: string, position = i): never => {
		throw { message, position } satisfies Located;
	};
	const ws = () => {
		while (i < text.length && ' \t\n\r'.includes(text.charAt(i))) i++;
	};
	const show = (c: string) => (c < ' ' ? 'control character' : `"${c}"`);
	const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

	const string = () => {
		const start = i++;
		for (;;) {
			const c = text[i];
			if (c === undefined) return fail('Unterminated string', start);
			if (c === '"') return void i++;
			if (c < ' ') return fail('Unescaped line break or control character inside a string');
			if (c === '\\') {
				const next = text[i + 1];
				if (next === 'u') {
					if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6)))
						return fail('Invalid \\u escape (needs 4 hex digits)');
					i += 6;
					continue;
				}
				if (next === undefined || !'"\\/bfnrt'.includes(next)) return fail('Invalid escape sequence');
				i += 2;
				continue;
			}
			i++;
		}
	};

	const value = (): void => {
		const c = text[i];
		if (c === undefined) return fail('Unexpected end of input');
		if (c === '"') return string();
		if (c === '{' || c === '[') {
			const close = c === '{' ? '}' : ']';
			i++;
			ws();
			if (text[i] === close) return void i++;
			for (;;) {
				ws();
				if (c === '{') {
					if (text[i] === undefined) return fail('Unexpected end of input — missing }');
					if (text[i] !== '"') return fail('Expected a double-quoted property name');
					string();
					ws();
					if (text[i] !== ':') return fail('Expected ":" after the property name');
					i++;
					ws();
				}
				value();
				ws();
				const next = text[i];
				if (next === close) return void i++;
				if (next === undefined) return fail(`Unexpected end of input — missing ${close}`);
				if (next !== ',') return fail(`Expected "," or "${close}" but found ${show(next)}`);
				i++;
				ws();
				if (text[i] === close) return fail(`Trailing comma before ${close}`);
			}
		}
		if (c === '-' || (c >= '0' && c <= '9')) {
			number.lastIndex = i;
			const match = number.exec(text);
			if (!match) return fail('Invalid number');
			i += match[0].length;
			return;
		}
		for (const literal of ['true', 'false', 'null']) {
			if (text.startsWith(literal, i)) return void (i += literal.length);
		}
		if (c === "'") return fail('Strings must use double quotes');
		return fail(`Unexpected ${show(c)}`);
	};

	try {
		ws();
		value();
		ws();
		const extra = text[i];
		if (extra !== undefined) fail(`Unexpected ${show(extra)} after the end of the JSON value`);
	} catch (err) {
		if (err && typeof err === 'object' && 'position' in err) return err as Located;
		// e.g. stack overflow on absurdly deep nesting: fall back to the engine's message.
	}
	return undefined;
}

/**
 * Parse JSON, throwing an Error whose message says what is wrong and where
 * (line and column).
 */
export function parseJson(text: string): unknown {
	if (text.trim() === '') throw new Error('Input is empty — paste some JSON.');
	try {
		return JSON.parse(text);
	} catch (err) {
		const found = findError(text);
		if (!found) throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
		const { line, column } = locate(text, found.position);
		throw new Error(`Invalid JSON: ${found.message} (line ${line}, column ${column})`);
	}
}

function sortDeep(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortDeep);
	if (value !== null && typeof value === 'object') {
		const source = value as Record<string, unknown>;
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(source).sort()) {
			// defineProperty so a "__proto__" key stays an ordinary own property.
			Object.defineProperty(sorted, key, {
				value: sortDeep(source[key]),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		return sorted;
	}
	return value;
}

/** Validate and re-serialise JSON. Empty input gives empty output. */
export function formatJson(text: string, options: FormatOptions = {}): string {
	if (text.trim() === '') return '';
	const { indent = '2', sortKeys = false } = options;
	const parsed = parseJson(text);
	const value = sortKeys ? sortDeep(parsed) : parsed;
	const space = indent === 'min' ? undefined : indent === 'tab' ? '\t' : Number(indent);
	return JSON.stringify(value, null, space);
}

/** Size, key count and nesting depth of a JSON document. */
export function jsonStats(text: string): JsonStats {
	let keys = 0;
	const walk = (value: unknown): number => {
		if (value === null || typeof value !== 'object') return 0;
		let deepest = 0;
		if (Array.isArray(value)) {
			for (const item of value) deepest = Math.max(deepest, walk(item));
		} else {
			for (const item of Object.values(value)) {
				keys++;
				deepest = Math.max(deepest, walk(item));
			}
		}
		return deepest + 1;
	};
	const depth = walk(parseJson(text));
	return { bytes: new TextEncoder().encode(text).length, keys, depth };
}
