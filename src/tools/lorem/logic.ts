/** Returns a number in [0, 1), like `Math.random`. Injectable so tests are deterministic. */
export type Rng = () => number;

export type LoremUnit = 'paragraphs' | 'sentences' | 'words';

export interface LoremOptions {
	unit: LoremUnit;
	/** How many paragraphs / sentences / words (1–1000). */
	count: number;
	/** Begin with the classic "Lorem ipsum dolor sit amet". */
	startWithLorem?: boolean;
	rng?: Rng;
}

export const MAX_COUNT = 1000;

const OPENING = ['lorem', 'ipsum', 'dolor', 'sit', 'amet'];

const WORDS = (
	'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna ' +
	'aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis ' +
	'aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat ' +
	'non proident sunt culpa qui officia deserunt mollit anim id est laborum at vero eos accusamus iusto odio ' +
	'dignissimos ducimus blanditiis praesentium voluptatum deleniti atque corrupti quos dolores quas molestias ' +
	'excepturi obcaecati cupiditate provident similique mollitia animi perspiciatis unde omnis iste natus error ' +
	'voluptatem accusantium doloremque laudantium totam rem aperiam eaque ipsa quae ab illo inventore veritatis ' +
	'quasi architecto beatae vitae dicta explicabo nemo ipsam quia voluptas aspernatur aut odit fugit consequuntur ' +
	'magni ratione sequi nesciunt neque porro quisquam dolorem adipisci numquam eius modi tempora magnam quaerat ' +
	'nobis eligendi optio cumque nihil impedit quo minus quod maxime placeat facere possimus assumenda repellendus ' +
	'temporibus autem quibusdam officiis debitis rerum necessitatibus saepe eveniet voluptates repudiandae recusandae ' +
	'itaque earum hic tenetur sapiente delectus reiciendis voluptatibus maiores alias perferendis doloribus asperiores'
).split(' ');

function int(rng: Rng, min: number, max: number): number {
	const r = Math.min(Math.max(rng(), 0), 1 - Number.EPSILON);
	return min + Math.floor(r * (max - min + 1));
}

function randomWords(rng: Rng, count: number, startWithLorem: boolean): string[] {
	const words: string[] = startWithLorem ? OPENING.slice(0, count) : [];
	while (words.length < count) {
		let index = int(rng, 0, WORDS.length - 1);
		// Never repeat a word back to back (stepping on, rather than re-rolling, always terminates).
		if (WORDS[index] === words[words.length - 1]) index = (index + 1) % WORDS.length;
		words.push(WORDS[index]!);
	}
	return words;
}

function sentence(rng: Rng, startWithLorem: boolean): string {
	const words = randomWords(rng, int(rng, 6, 14), startWithLorem);
	// Occasionally drop a comma somewhere in the middle of longer sentences.
	if (words.length >= 9 && rng() < 0.5) {
		const at = int(rng, 3, words.length - 4);
		words[at] = `${words[at]!},`;
	}
	const text = words.join(' ');
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function paragraph(rng: Rng, startWithLorem: boolean): string {
	const sentences: string[] = [];
	const total = int(rng, 3, 7);
	for (let i = 0; i < total; i++) sentences.push(sentence(rng, startWithLorem && i === 0));
	return sentences.join(' ');
}

/** Generate lorem ipsum text. Paragraphs are separated by a blank line. */
export function generateLorem(options: LoremOptions): string {
	const { unit, count, startWithLorem = false, rng = Math.random } = options;
	if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
		throw new Error(`Count must be a whole number between 1 and ${MAX_COUNT}.`);
	}
	switch (unit) {
		case 'words': {
			const text = randomWords(rng, count, startWithLorem).join(' ');
			return startWithLorem ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;
		}
		case 'sentences':
			return Array.from({ length: count }, (_, i) => sentence(rng, startWithLorem && i === 0)).join(' ');
		case 'paragraphs':
			return Array.from({ length: count }, (_, i) => paragraph(rng, startWithLorem && i === 0)).join('\n\n');
		default:
			throw new Error(`Unknown unit "${String(unit)}".`);
	}
}
