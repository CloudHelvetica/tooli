import { FINANCIAL_KINDS, findSecrets, SECRET_KINDS, type SecretKind } from '~/lib/secrets';

/**
 * Decoding for OpenAI's Privacy Filter, a token classifier that tags each token with one of
 * 33 BIOES labels (O, then B-/I-/E-/S- for eight categories). Everything here is pure so it can
 * be tested without the model.
 */

export const CATEGORIES = {
	private_person: { label: 'Names', placeholder: 'PERSON' },
	private_address: { label: 'Addresses', placeholder: 'ADDRESS' },
	private_email: { label: 'Email addresses', placeholder: 'EMAIL' },
	private_phone: { label: 'Phone numbers', placeholder: 'PHONE' },
	account_number: { label: 'Account and card numbers', placeholder: 'ACCOUNT' },
	private_date: { label: 'Personal dates', placeholder: 'DATE' },
	private_url: { label: 'Personal URLs', placeholder: 'URL' },
	secret: { label: 'Passwords and keys', placeholder: 'SECRET' },
} as const;

export type Category = keyof typeof CATEGORIES;

export function isCategory(value: string): value is Category {
	return Object.hasOwn(CATEGORIES, value);
}

type Tag = 'O' | 'B' | 'I' | 'E' | 'S';

export function parseLabel(label: string): { tag: Tag; category: string } {
	const match = /^([BIES])-(.+)$/.exec(label);
	return match ? { tag: match[1] as Tag, category: match[2]! } : { tag: 'O', category: '' };
}

function allowed(from: { tag: Tag; category: string }, to: { tag: Tag; category: string }): boolean {
	const open = from.tag === 'B' || from.tag === 'I';
	if (open) return (to.tag === 'I' || to.tag === 'E') && to.category === from.category;
	return to.tag === 'O' || to.tag === 'B' || to.tag === 'S';
}

/** Log-softmax of one row of logits. */
export function logSoftmax(row: ArrayLike<number>): Float64Array {
	let max = -Infinity;
	for (let i = 0; i < row.length; i++) max = Math.max(max, row[i]!);
	let sum = 0;
	for (let i = 0; i < row.length; i++) sum += Math.exp(row[i]! - max);
	const log = Math.log(sum) + max;
	const out = new Float64Array(row.length);
	for (let i = 0; i < row.length; i++) out[i] = row[i]! - log;
	return out;
}

/**
 * The most likely label sequence that is valid BIOES: a span opens with B and closes with E, or
 * is a single S, and never changes category in between. Picking each token's best label on its
 * own can leave spans half open, which is why the model's authors decode this way.
 *
 * `logits` is row-major, `tokens × labels`. Returns a label index per token.
 */
export function viterbi(logits: ArrayLike<number>, tokens: number, labels: string[]): number[] {
	const n = labels.length;
	if (tokens === 0) return [];
	const parsed = labels.map(parseLabel);
	const canStart = parsed.map((p) => p.tag === 'O' || p.tag === 'B' || p.tag === 'S');
	const canEnd = parsed.map((p) => p.tag === 'O' || p.tag === 'E' || p.tag === 'S');
	const previous: number[][] = parsed.map((to) =>
		parsed.flatMap((from, i) => (allowed(from, to) ? [i] : [])),
	);

	const row = (t: number) => logSoftmax(Array.prototype.slice.call(logits, t * n, (t + 1) * n) as number[]);
	let score = Float64Array.from(row(0), (s, j) => (canStart[j] ? s : -Infinity));
	const back: Int32Array[] = [];
	for (let t = 1; t < tokens; t++) {
		const emit = row(t);
		const next = new Float64Array(n).fill(-Infinity);
		const from = new Int32Array(n).fill(-1);
		for (let j = 0; j < n; j++) {
			for (const i of previous[j]!) {
				const s = score[i]! + emit[j]!;
				if (s > next[j]!) {
					next[j] = s;
					from[j] = i;
				}
			}
		}
		back.push(from);
		score = next;
	}

	let best = -1;
	for (let j = 0; j < n; j++) {
		if (canEnd[j] && (best < 0 || score[j]! > score[best]!)) best = j;
	}
	const path = [best];
	for (let t = tokens - 2; t >= 0; t--) path.unshift(back[t]![path[0]!]!);
	return path;
}

export interface TokenSpan {
	category: string;
	/** First and one-past-last token index. */
	start: number;
	end: number;
}

/** Group a decoded label path into spans. */
export function spansFromPath(path: number[], labels: string[]): TokenSpan[] {
	const spans: TokenSpan[] = [];
	let open: TokenSpan | undefined;
	path.forEach((index, t) => {
		const { tag, category } = parseLabel(labels[index] ?? 'O');
		if (tag === 'S') spans.push({ category, start: t, end: t + 1 });
		else if (tag === 'B') open = { category, start: t, end: t + 1 };
		else if ((tag === 'I' || tag === 'E') && open) {
			open.end = t + 1;
			if (tag === 'E') {
				spans.push(open);
				open = undefined;
			}
		}
	});
	return spans;
}

/** GPT-2's byte-level BPE writes each byte as a printable character; this undoes that. */
const BYTE_OF = (() => {
	const bytes: number[] = [];
	for (let b = 33; b <= 126; b++) bytes.push(b);
	for (let b = 161; b <= 172; b++) bytes.push(b);
	for (let b = 174; b <= 255; b++) bytes.push(b);
	const chars = [...bytes];
	let extra = 0;
	for (let b = 0; b < 256; b++) {
		if (!bytes.includes(b)) {
			bytes.push(b);
			chars.push(256 + extra++);
		}
	}
	return new Map(chars.map((c, i) => [String.fromCharCode(c), bytes[i]!]));
})();

/** How many bytes of the input a byte-level token covers, or undefined if it isn't one. */
export function tokenByteLength(token: string): number | undefined {
	let length = 0;
	for (const char of token) {
		if (!BYTE_OF.has(char)) return undefined;
		length++;
	}
	return length;
}

/**
 * Where each token sits in `text`, as UTF-16 offsets. `tokens` are the vocabulary strings of the
 * tokens, with `null` for special tokens that stand for no text. Returns undefined when the tokens
 * don't add up to the text, e.g. because the tokenizer changed it first.
 */
export function tokenOffsets(text: string, tokens: (string | null)[]): [number, number][] | undefined {
	// For each UTF-8 byte: the UTF-16 offsets where its character starts and ends.
	const charStart: number[] = [];
	const charEnd: number[] = [];
	let offset = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		const bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
		for (let i = 0; i < bytes; i++) {
			charStart.push(offset);
			charEnd.push(offset + char.length);
		}
		offset += char.length;
	}
	const total = charStart.length;
	// A token can start or end inside a character: widen it to whole characters.
	const startAt = (byte: number) => (byte < total ? charStart[byte]! : offset);
	const endAt = (byte: number) => (byte === 0 ? 0 : charEnd[byte - 1]!);

	const out: [number, number][] = [];
	let byte = 0;
	for (const token of tokens) {
		const length = token === null ? 0 : tokenByteLength(token);
		if (length === undefined || byte + length > total) return undefined;
		const start = startAt(byte);
		out.push([start, length === 0 ? start : endAt(byte + length)]);
		byte += length;
	}
	return byte === total ? out : undefined;
}

export interface Entity {
	category: Category;
	start: number;
	end: number;
	text: string;
	/** Mean probability of the chosen labels, 0–1. */
	score: number;
}

/** Turn token spans into character spans of `text`, trimming the spaces tokens carry. */
export function entitiesFrom(
	text: string,
	spans: TokenSpan[],
	offsets: [number, number][],
	scores: number[],
	base = 0,
): Entity[] {
	const out: Entity[] = [];
	for (const span of spans) {
		if (!isCategory(span.category)) continue;
		let start = offsets[span.start]![0];
		let end = offsets[span.end - 1]![1];
		while (start < end && /\s/.test(text[start]!)) start++;
		while (end > start && /\s/.test(text[end - 1]!)) end--;
		if (end <= start) continue;
		let total = 0;
		for (let t = span.start; t < span.end; t++) total += scores[t]!;
		out.push({
			category: span.category,
			start: base + start,
			end: base + end,
			text: text.slice(start, end),
			score: total / (span.end - span.start),
		});
	}
	return out;
}

/**
 * Split long text into pieces of at most `max` characters, at blank lines, then line ends, then
 * spaces, so each piece can be sent to the model on its own. Returns each piece with its offset.
 */
export function chunkText(text: string, max = 4000): { text: string; start: number }[] {
	const chunks: { text: string; start: number }[] = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(text.length, start + max);
		if (end < text.length) {
			const window = text.slice(start, end);
			const at = ['\n\n', '\n', ' ']
				.map((separator) => window.lastIndexOf(separator) + separator.length)
				.find((cut) => cut > max / 4);
			if (at) end = start + at;
		}
		chunks.push({ text: text.slice(start, end), start });
		start = end;
	}
	return chunks;
}

export type Style = 'placeholder' | 'block' | 'label';

/** Two spellings of the same thing share a placeholder: case and spacing don't matter. */
function identity(entity: Entity): string {
	return `${entity.category}\u0000${entity.text.toLowerCase().replace(/\s+/g, ' ')}`;
}

/**
 * Replace the entities (sorted, not overlapping) in `text`. `placeholder` gives numbered
 * placeholders like [PERSON_1] that repeat for the same value; `block` blacks out each
 * character; `label` writes just the category, like [PERSON].
 */
export function applyRedactions(text: string, entities: Entity[], style: Style): string {
	const numbers = new Map<string, string>();
	const counts = new Map<string, number>();
	let out = '';
	let cursor = 0;
	for (const entity of entities) {
		if (entity.start < cursor) continue;
		out += text.slice(cursor, entity.start);
		const prefix = CATEGORIES[entity.category].placeholder;
		if (style === 'block') {
			out += entity.text.replace(/[^\s]/g, '█');
		} else if (style === 'label') {
			out += `[${prefix}]`;
		} else {
			const id = identity(entity);
			let placeholder = numbers.get(id);
			if (!placeholder) {
				const n = (counts.get(prefix) ?? 0) + 1;
				counts.set(prefix, n);
				placeholder = `[${prefix}_${n}]`;
				numbers.set(id, placeholder);
			}
			out += placeholder;
		}
		cursor = entity.end;
	}
	return out + text.slice(cursor);
}

/** Sort entities and drop any that overlap an earlier, longer one. */
export function mergeEntities(entities: Entity[]): Entity[] {
	const sorted = [...entities].sort((a, b) => a.start - b.start || b.end - a.end);
	const out: Entity[] = [];
	for (const entity of sorted) {
		const last = out.at(-1);
		if (last && entity.start < last.end) {
			if (entity.end - entity.start > last.end - last.start) out[out.length - 1] = entity;
			continue;
		}
		out.push(entity);
	}
	return out;
}

/** Tooli's pattern rules (the ones the Secret Scanner uses), as a backstop for the model. */
export function patternEntities(text: string): Entity[] {
	const categoryOf = (kind: SecretKind): Category | undefined =>
		kind === 'email'
			? 'private_email'
			: kind === 'phone'
				? 'private_phone'
				: FINANCIAL_KINDS.includes(kind)
					? 'account_number'
					: SECRET_KINDS.includes(kind)
						? 'secret'
						: undefined;
	return findSecrets(text, { kinds: [...SECRET_KINDS, ...FINANCIAL_KINDS, 'email', 'phone'] }).flatMap(
		(finding) => {
			const category = categoryOf(finding.kind);
			return category
				? [{ category, start: finding.start, end: finding.end, text: finding.value, score: 1 }]
				: [];
		},
	);
}
