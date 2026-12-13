export interface TextStats {
	/** User-perceived characters (grapheme clusters), so an emoji counts as one. */
	characters: number;
	charactersNoSpaces: number;
	words: number;
	sentences: number;
	paragraphs: number;
	lines: number;
	/** Size when encoded as UTF-8. */
	bytes: number;
	/** Estimated reading time in seconds at `WORDS_PER_MINUTE`. */
	readingSeconds: number;
}

export const WORDS_PER_MINUTE = 200;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** The words of a text, in order (locale-aware, so CJK text is segmented too). */
export function words(text: string): string[] {
	const out: string[] = [];
	for (const part of wordSegmenter.segment(text)) {
		if (part.isWordLike) out.push(part.segment);
	}
	return out;
}

export function textStats(text: string): TextStats {
	let characters = 0;
	let charactersNoSpaces = 0;
	for (const { segment } of graphemes.segment(text)) {
		characters++;
		if (!/^\s+$/u.test(segment)) charactersNoSpaces++;
	}

	let sentences = 0;
	for (const { segment } of sentenceSegmenter.segment(text)) {
		// Only count segments that contain a letter or digit ("..." alone is not a sentence).
		if (/[\p{L}\p{N}]/u.test(segment)) sentences++;
	}

	const wordCount = words(text).length;
	return {
		characters,
		charactersNoSpaces,
		words: wordCount,
		sentences,
		paragraphs: text.split(/\r?\n\s*\r?\n/).filter((p) => p.trim() !== '').length,
		lines: text === '' ? 0 : text.split(/\r\n|\r|\n/).length,
		bytes: new TextEncoder().encode(text).length,
		readingSeconds: Math.ceil((wordCount / WORDS_PER_MINUTE) * 60),
	};
}

/** The `limit` most frequent words (case-insensitive); ties keep first-seen order. */
export function topWords(text: string, limit = 5): { word: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const word of words(text)) {
		const key = word.toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return [...counts]
		.map(([word, count]) => ({ word, count }))
		.sort((a, b) => b.count - a.count)
		.slice(0, limit);
}

/** Format seconds as "45 s", "3 min" or "3 min 20 s". */
export function formatDuration(seconds: number): string {
	if (seconds < 60) return `${seconds} s`;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
