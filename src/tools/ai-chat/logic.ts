/**
 * The parts of the AI chat that don't need a model or the DOM: splitting files into passages,
 * finding the passages that answer a question (BM25 search), fitting files and chat history into
 * the model's context window, and the prompts for reading files too long to fit in one go.
 *
 * Files of any length work in two ways. "Auto" puts whole files in the prompt when they fit and
 * otherwise only the passages that best match the question. "Read everything" goes through the
 * files part by part, takes notes on each part, then answers from the notes, so nothing is left
 * out however long the files are.
 */

export interface Doc {
	name: string;
	text: string;
	/** Offsets in `text` where each page (or slide, sheet, chapter) starts, for citing. */
	pages?: number[];
	/** What a page is called in this file, e.g. "page" or "sheet". */
	pageLabel?: string;
}

export interface Chunk {
	/** 1-based number shown to the model and in citations, unique across all files. */
	n: number;
	/** Index of the file in the docs list. */
	doc: number;
	start: number;
	end: number;
	text: string;
	/** 1-based page the chunk starts on, if the file has pages. */
	page?: number;
	tokens: number;
}

export type Role = 'system' | 'user' | 'assistant';

export interface ChatMessage {
	role: Role;
	content: string;
}

/** Roughly how many tokens a text is for a modern multilingual tokenizer: a little high, to be safe. */
export function estimateTokens(text: string): number {
	let cjk = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (
			(code >= 0x3040 && code <= 0x30ff) ||
			(code >= 0x3400 && code <= 0x9fff) ||
			(code >= 0xac00 && code <= 0xd7af) ||
			(code >= 0xf900 && code <= 0xfaff)
		) {
			cjk++;
		}
	}
	return Math.ceil(cjk + (text.length - cjk) / 3.2);
}

/** Split `text` into spans of at most about `maxTokens`, at paragraph, line, sentence or word breaks. */
export function splitText(text: string, maxTokens = 320): { start: number; end: number }[] {
	const maxChars = Math.max(64, Math.floor(maxTokens * 3.2));
	const spans: { start: number; end: number }[] = [];
	let start = 0;
	while (start < text.length) {
		// Skip leading whitespace so passages don't start with blank lines.
		while (start < text.length && /\s/.test(text[start]!)) start++;
		if (start >= text.length) break;
		let end = Math.min(text.length, start + maxChars);
		if (end < text.length) {
			const window = text.slice(start, end);
			const min = Math.floor(window.length * 0.4);
			const breaks = [/\n\s*\n/g, /\n/g, /[.!?。！？]["')\]]?\s/g, /\s/g];
			for (const pattern of breaks) {
				let best = -1;
				for (const match of window.matchAll(pattern)) {
					const at = match.index! + match[0].length;
					if (at >= min) best = at;
				}
				if (best > 0) {
					end = start + best;
					break;
				}
			}
		}
		let trimmed = end;
		while (trimmed > start && /\s/.test(text[trimmed - 1]!)) trimmed--;
		if (trimmed > start) spans.push({ start, end: trimmed });
		start = end;
	}
	return spans;
}

/** The 1-based page that `offset` falls on, given page start offsets. */
export function pageAt(pages: number[] | undefined, offset: number): number | undefined {
	if (!pages?.length) return undefined;
	let lo = 0;
	let hi = pages.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (pages[mid]! <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
}

/** Every file's passages, numbered from 1 across all files. */
export function chunkDocs(docs: readonly Doc[], maxTokens = 320): Chunk[] {
	const chunks: Chunk[] = [];
	docs.forEach((doc, index) => {
		for (const span of splitText(doc.text, maxTokens)) {
			const text = doc.text.slice(span.start, span.end);
			chunks.push({
				n: chunks.length + 1,
				doc: index,
				start: span.start,
				end: span.end,
				text,
				page: pageAt(doc.pages, span.start),
				tokens: estimateTokens(text),
			});
		}
	});
	return chunks;
}

const STOPWORDS = new Set(
	(
		'a an and are as at be been but by can could did do does for from had has have he her his how i if in ' +
		'into is it its me my no not of on or our she so than that the their them then there these they this ' +
		'those to us was we were what when where which who whom why will with would you your about also any ' +
		'just more most other some such only own same too very s t don should now tell please give show find ' +
		'file files document documents doc text say says said'
	).split(' '),
);

/** Light English suffix stripping, so "invoices" matches "invoice" and "running" matches "run". */
function stem(word: string): string {
	if (word.length <= 3 || /\d/.test(word)) return word;
	for (const [suffix, keep] of [
		['ies', 'y'],
		['sses', 'ss'],
		['ing', ''],
		['edly', ''],
		['ed', ''],
		['ly', ''],
		['ches', 'ch'],
		['shes', 'sh'],
		['xes', 'x'],
		['s', ''],
	] as const) {
		if (
			word.endsWith(suffix) &&
			word.length - suffix.length >= (suffix === 's' ? 3 : 2) &&
			!/(ss|us|is)$/.test(word)
		) {
			let base = word.slice(0, -suffix.length) + keep;
			// "running" -> "runn" -> "run"
			if (suffix === 'ing' || suffix === 'ed') base = base.replace(/([^aeiouslz])\1$/, '$1');
			return base;
		}
	}
	return word;
}

/** Search terms in `text`: lower-case words and numbers without accents, minus common words. */
export function terms(text: string): string[] {
	const words = text
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.match(/[\p{L}\p{N}]+(?:[._'-][\p{L}\p{N}]+)*/gu);
	if (!words) return [];
	const out: string[] = [];
	for (const word of words) {
		// Han, kana and Hangul have no spaces: index them as overlapping pairs of characters.
		if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)) {
			const chars = [...word];
			if (chars.length === 1) out.push(word);
			for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
			continue;
		}
		const clean = word.replace(/'s$/, '');
		if (STOPWORDS.has(clean)) continue;
		out.push(stem(clean));
	}
	return out;
}

export interface SearchIndex {
	search(query: string, limit?: number): { chunk: Chunk; score: number }[];
}

/** Okapi BM25 over the passages: the standard keyword ranking that search engines use. */
export function buildIndex(chunks: readonly Chunk[], k1 = 1.2, b = 0.75): SearchIndex {
	const docTerms = chunks.map((chunk) => {
		const counts = new Map<string, number>();
		for (const term of terms(chunk.text)) counts.set(term, (counts.get(term) ?? 0) + 1);
		return { counts, length: [...counts.values()].reduce((a, c) => a + c, 0) };
	});
	const df = new Map<string, number>();
	for (const { counts } of docTerms) for (const term of counts.keys()) df.set(term, (df.get(term) ?? 0) + 1);
	const avg = docTerms.reduce((a, d) => a + d.length, 0) / Math.max(1, docTerms.length);
	const total = chunks.length;
	return {
		search(query, limit = 20) {
			const q = [...new Set(terms(query))];
			const results: { chunk: Chunk; score: number }[] = [];
			chunks.forEach((chunk, i) => {
				const { counts, length } = docTerms[i]!;
				let score = 0;
				for (const term of q) {
					const tf = counts.get(term);
					if (!tf) continue;
					const n = df.get(term)!;
					const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
					score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * length) / (avg || 1)));
				}
				if (score > 0) results.push({ chunk, score });
			});
			results.sort((a, b) => b.score - a.score || a.chunk.n - b.chunk.n);
			return results.slice(0, limit);
		},
	};
}

export type ContextMode = 'all' | 'search' | 'sample';

export interface Selection {
	mode: ContextMode;
	/** The chosen passages, in reading order. */
	chunks: Chunk[];
	tokens: number;
}

/** `count` passages spread evenly through the list, always including the first of each file. */
function spread(chunks: readonly Chunk[], budget: number): Chunk[] {
	const picked = new Map<number, Chunk>();
	let used = 0;
	const add = (chunk: Chunk) => {
		if (picked.has(chunk.n) || used + chunk.tokens > budget) return;
		picked.set(chunk.n, chunk);
		used += chunk.tokens;
	};
	const firsts = chunks.filter((c, i) => i === 0 || chunks[i - 1]!.doc !== c.doc);
	firsts.forEach(add);
	const average = chunks.reduce((a, c) => a + c.tokens, 0) / Math.max(1, chunks.length);
	const room = Math.max(1, Math.floor((budget - used) / Math.max(1, average)));
	const step = chunks.length / room;
	for (let i = 0; i < room && used < budget; i++) add(chunks[Math.floor(i * step)]!);
	return [...picked.values()];
}

/**
 * The passages to put in the prompt for `question`, within `budget` tokens: all of them when
 * they fit, otherwise the best matches for the question (and the previous question, for
 * follow-ups like "and the year before?"), plus their neighbours when there's room. When nothing
 * matches, e.g. "summarise this", passages spread through the files.
 */
export function selectContext(
	chunks: readonly Chunk[],
	index: SearchIndex,
	question: string,
	budget: number,
	previousQuestion = '',
): Selection {
	const total = chunks.reduce((a, c) => a + c.tokens, 0);
	if (total <= budget) return { mode: 'all', chunks: [...chunks], tokens: total };

	const scores = new Map<number, number>();
	for (const { chunk, score } of index.search(question, 200)) scores.set(chunk.n, score);
	if (previousQuestion) {
		for (const { chunk, score } of index.search(previousQuestion, 50)) {
			scores.set(chunk.n, (scores.get(chunk.n) ?? 0) + score * 0.35);
		}
	}
	if (!scores.size) {
		const picked = spread(chunks, budget);
		picked.sort((a, b) => a.n - b.n);
		return { mode: 'sample', chunks: picked, tokens: picked.reduce((a, c) => a + c.tokens, 0) };
	}
	const byN = new Map(chunks.map((c) => [c.n, c]));
	const ranked = [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
	const best = ranked[0]![1];
	const picked = new Map<number, Chunk>();
	let used = 0;
	const add = (chunk: Chunk | undefined): boolean => {
		if (!chunk || picked.has(chunk.n)) return false;
		if (used + chunk.tokens > budget) return false;
		picked.set(chunk.n, chunk);
		used += chunk.tokens;
		return true;
	};
	for (const [n] of ranked) add(byN.get(n));
	// Room left: add the passages either side of strong matches, which often finish the thought.
	for (const [n, score] of ranked) {
		if (score < best * 0.3) break;
		for (const near of [n + 1, n - 1]) {
			const chunk = byN.get(near);
			if (chunk && chunk.doc === byN.get(n)!.doc) add(chunk);
		}
	}
	const list = [...picked.values()].sort((a, b) => a.n - b.n);
	return { mode: 'search', chunks: list, tokens: used };
}

/** Where a passage comes from, for the model and the reader: "report.pdf, page 3". */
export function chunkSource(chunk: Chunk, docs: readonly Doc[]): string {
	const doc = docs[chunk.doc];
	if (!doc) return '';
	return chunk.page && (doc.pages?.length ?? 0) > 1
		? `${doc.name}, ${doc.pageLabel ?? 'page'} ${chunk.page}`
		: doc.name;
}

/** The passages as the model sees them: numbered, with their source, so it can cite [n]. */
export function formatPassages(chunks: readonly Chunk[], docs: readonly Doc[]): string {
	return chunks.map((chunk) => `[${chunk.n}] (${chunkSource(chunk, docs)})\n${chunk.text}`).join('\n\n');
}

export const DEFAULT_SYSTEM =
	'You are a helpful, accurate assistant running privately on the user’s own device. Answer clearly and concisely, using Markdown where it helps.';

/** Instructions added to the system prompt when files are attached. */
export function filesInstruction(docs: readonly Doc[], mode: ContextMode | 'notes'): string {
	const names = docs.map((d) => d.name).join(', ');
	const how =
		mode === 'all'
			? 'The full text of the files is included with the question, split into numbered passages.'
			: mode === 'notes'
				? 'The files were too long to read at once, so notes were taken on every part of them; the notes are included with the question.'
				: 'The files are too long to include in full, so the passages that best match the question are included, numbered. Other parts of the files are not shown.';
	return `The user has attached these files: ${names}. ${how} Base your answer on them, cite the passages you use with their numbers in square brackets, like [3], and say so if the answer isn’t in them.`;
}

/** The user's turn with its passages, as sent to the model. */
export function userTurn(question: string, passages: string): string {
	if (!passages) return question;
	return `<files>\n${passages}\n</files>\n\n${question}`;
}

/**
 * The most recent turns of the conversation that fit in `budget` tokens, oldest first. Earlier
 * turns are dropped whole, a user turn and its answer together, so the model never sees an answer
 * without its question.
 */
export function fitHistory(history: readonly ChatMessage[], budget: number): ChatMessage[] {
	const kept: ChatMessage[] = [];
	let used = 0;
	for (let i = history.length - 1; i >= 0; i--) {
		const message = history[i]!;
		const cost = estimateTokens(message.content) + 4;
		if (used + cost > budget) break;
		kept.unshift(message);
		used += cost;
	}
	while (kept.length && kept[0]!.role !== 'user') kept.shift();
	return kept;
}

/** Group passages into parts of at most `budget` tokens, keeping each file's passages together in order. */
export function planParts(chunks: readonly Chunk[], budget: number): Chunk[][] {
	const parts: Chunk[][] = [];
	let current: Chunk[] = [];
	let used = 0;
	for (const chunk of chunks) {
		if (current.length && used + chunk.tokens > budget) {
			parts.push(current);
			current = [];
			used = 0;
		}
		current.push(chunk);
		used += chunk.tokens;
	}
	if (current.length) parts.push(current);
	return parts;
}

/** The prompt for taking notes on one part of the files, for "Read everything". */
export function notesPrompt(question: string, passages: string, part: number, parts: number): ChatMessage[] {
	return [
		{
			role: 'system',
			content:
				'You read part of a long document for someone who will answer a question from your notes. Write concise notes of everything in this part that helps answer the question: facts, figures, names, dates and short quotes. Keep the passage numbers in square brackets, like [12], after each note. If nothing in this part helps, reply with exactly: NOTHING',
		},
		{
			role: 'user',
			content: `Part ${part} of ${parts}:\n<files>\n${passages}\n</files>\n\nQuestion: ${question}\n\nNotes:`,
		},
	];
}

/** Whether a note-taking answer said the part had nothing useful. */
export function isEmptyNote(note: string): boolean {
	const clean = note.replace(/[*_`.\s]/g, '').toUpperCase();
	return clean === '' || (clean.startsWith('NOTHING') && clean.length < 20);
}

/** Group notes into batches that fit in `budget`, for when the notes themselves are too long. */
export function batchNotes(notes: readonly string[], budget: number): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let used = 0;
	for (const note of notes) {
		const cost = estimateTokens(note) + 8;
		if (current.length && used + cost > budget) {
			batches.push(current);
			current = [];
			used = 0;
		}
		current.push(note);
		used += cost;
	}
	if (current.length) batches.push(current);
	return batches;
}

/**
 * Split a reasoning model's output into its thinking and its answer. Qwen3.5's chat template opens
 * the <think> tag itself, so with thinking on, everything before </think> is thinking.
 */
export function splitThinking(
	text: string,
	thinkingOn = false,
): { thinking: string; answer: string; thinkingDone: boolean } {
	const open = text.indexOf('<think>');
	const close = text.indexOf('</think>');
	if (close >= 0) {
		const start = open >= 0 && open < close ? open + '<think>'.length : 0;
		return {
			thinking: text.slice(start, close).trim(),
			answer: text.slice(close + '</think>'.length).trimStart(),
			thinkingDone: true,
		};
	}
	if (open >= 0)
		return { thinking: text.slice(open + '<think>'.length).trim(), answer: '', thinkingDone: false };
	if (thinkingOn) return { thinking: text.trim(), answer: '', thinkingDone: false };
	return { thinking: '', answer: text, thinkingDone: true };
}

/** The passage numbers an answer cites, such as [3] or [3, 5] or [3-5], that exist in `known`. */
export function citations(answer: string, known: ReadonlySet<number>): number[] {
	const found = new Set<number>();
	for (const match of answer.matchAll(/\[(\d+(?:\s*[-–,]\s*\d+)*)\]/g)) {
		for (const part of match[1]!.split(',')) {
			const [a, b] = part.split(/[-–]/).map((s) => Number(s.trim()));
			if (a === undefined || Number.isNaN(a)) continue;
			const end = b !== undefined && !Number.isNaN(b) && b >= a && b - a < 50 ? b : a;
			for (let n = a; n <= end; n++) if (known.has(n)) found.add(n);
		}
	}
	return [...found].sort((x, y) => x - y);
}

export interface Turn {
	role: 'user' | 'assistant';
	content: string;
	/** For answers: the model's reasoning, shown folded. */
	thinking?: string;
	/** For answers: the passages the model was given, by number. */
	sources?: number[];
	/** For answers: how the files were used. */
	mode?: ContextMode | 'notes';
	model?: string;
	stats?: string;
}

/** The conversation as a Markdown document, for saving. */
export function chatMarkdown(title: string, turns: readonly Turn[], docs: readonly Doc[]): string {
	const lines = [`# ${title}`, ''];
	if (docs.length) lines.push(`Files: ${docs.map((d) => d.name).join(', ')}`, '');
	for (const turn of turns) {
		lines.push(turn.role === 'user' ? '## You' : `## AI${turn.model ? ` (${turn.model})` : ''}`, '');
		lines.push(turn.content.trim(), '');
	}
	return lines.join('\n').trimEnd() + '\n';
}

/** A short title for a chat from its first question. */
export function chatTitle(question: string): string {
	const line = question.replace(/\s+/g, ' ').trim();
	if (line.length <= 48) return line || 'New chat';
	const cut = line.slice(0, 48);
	const space = cut.lastIndexOf(' ');
	return `${space > 24 ? cut.slice(0, space) : cut}…`;
}

/** "1.2 GB" / "650 MB" for model download sizes. */
export function formatSize(bytes: number): string {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
	return `${Math.round(bytes / 1e6)} MB`;
}

/**
 * How many prompt tokens to read at a time. Each piece's attention scores take memory in
 * proportion to the piece times everything before it; this keeps that near 4M scores per head.
 */
export function prefillChunk(promptTokens: number): number {
	return Math.max(256, Math.min(2048, Math.floor(4_194_304 / Math.max(1, promptTokens))));
}

/**
 * Why there is no WebGPU and what to do about it, from the browser's user agent. Without it the
 * model runs on the CPU, which is several times slower.
 */
export function gpuAdvice(userAgent: string): string {
	const slow =
		'No GPU here, so models run on the CPU: answers are several times slower. The 0.8B model is the quickest.';
	const firefox = /Firefox\//.test(userAgent);
	const linux = /Linux|X11/.test(userAgent) && !/Android/.test(userAgent);
	if (firefox && linux) {
		return `${slow} Firefox doesn’t turn on WebGPU on Linux yet (only on Windows and Mac). To use your graphics card, open about:config, set dom.webgpu.enabled to true and reload, or use Chrome or Edge.`;
	}
	if (firefox) {
		return `${slow} Update Firefox (WebGPU arrived in Firefox 141 on Windows and 145 on Mac), or use Chrome or Edge.`;
	}
	if (/Safari\//.test(userAgent) && !/Chrome|Chromium|Edg\//.test(userAgent)) {
		return `${slow} WebGPU needs Safari 26 or later.`;
	}
	if (/Chrome|Chromium|Edg\//.test(userAgent) && linux) {
		return `${slow} On Linux, Chrome turns on WebGPU only for some graphics cards and drivers; chrome://gpu shows why. You can try turning on chrome://flags/#enable-unsafe-webgpu and chrome://flags/#enable-vulkan.`;
	}
	return `${slow} This browser or graphics driver doesn’t offer WebGPU; updating either may help.`;
}
