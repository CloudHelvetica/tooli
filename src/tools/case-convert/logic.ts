/**
 * Split an identifier or phrase into words.
 * Handles separators, camelCase / PascalCase humps, acronyms and digits:
 * "parseHTTPResponse" → ["parse", "HTTP", "Response"], "user_id2Name" → ["user", "id2", "Name"].
 */
export function splitWords(text: string): string[] {
	return text
		.replace(/['’]/g, '') // don't → dont, so contractions stay one word
		.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2') // fooBar → foo Bar, v2Beta → v2 Beta
		.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2') // HTTPResponse → HTTP Response
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word !== '');
}

function capitalize(word: string): string {
	const first = [...word][0] ?? '';
	return first.toUpperCase() + word.slice(first.length).toLowerCase();
}

/** Apply `fn` to each line separately so a list of identifiers stays a list. */
function perLine(text: string, fn: (words: string[]) => string): string {
	return text
		.split('\n')
		.map((line) => fn(splitWords(line)))
		.join('\n');
}

function joined(text: string, separator: string, transform: (word: string) => string): string {
	return perLine(text, (words) => words.map(transform).join(separator));
}

const lower = (word: string) => word.toLowerCase();
const upper = (word: string) => word.toUpperCase();

export function titleCase(text: string): string {
	return text.toLowerCase().replace(/(?<![\p{L}\p{N}'’])\p{L}/gu, (c) => c.toUpperCase());
}

export function sentenceCase(text: string): string {
	return text
		.toLowerCase()
		.replace(/(^|[.!?…]\s+|\n\s*)(\p{L})/gu, (_, before: string, c: string) => before + c.toUpperCase());
}

export function camelCase(text: string): string {
	return perLine(text, (words) =>
		words.map((word, i) => (i === 0 ? lower(word) : capitalize(word))).join(''),
	);
}

export function pascalCase(text: string): string {
	return joined(text, '', capitalize);
}

export function snakeCase(text: string): string {
	return joined(text, '_', lower);
}

export function constantCase(text: string): string {
	return joined(text, '_', upper);
}

export function kebabCase(text: string): string {
	return joined(text, '-', lower);
}

export function dotCase(text: string): string {
	return joined(text, '.', lower);
}

/** URL slug: kebab-case with accents stripped and anything outside a–z / 0–9 removed. */
export function slug(text: string): string {
	const ascii = text
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.replace(/ß/g, 'ss')
		.replace(/[^\p{ASCII}]/gu, ' ');
	return kebabCase(ascii);
}

export const CASES = [
	{ id: 'lower', label: 'lower case', convert: (text: string) => text.toLowerCase() },
	{ id: 'upper', label: 'UPPER CASE', convert: (text: string) => text.toUpperCase() },
	{ id: 'title', label: 'Title Case', convert: titleCase },
	{ id: 'sentence', label: 'Sentence case', convert: sentenceCase },
	{ id: 'camel', label: 'camelCase', convert: camelCase },
	{ id: 'pascal', label: 'PascalCase', convert: pascalCase },
	{ id: 'snake', label: 'snake_case', convert: snakeCase },
	{ id: 'constant', label: 'CONSTANT_CASE', convert: constantCase },
	{ id: 'kebab', label: 'kebab-case', convert: kebabCase },
	{ id: 'dot', label: 'dot.case', convert: dotCase },
	{ id: 'slug', label: 'slug', convert: slug },
] as const;
