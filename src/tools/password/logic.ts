/** Returns `length` random bytes. Injectable so tests are deterministic. */
export type RandomBytes = (length: number) => Uint8Array;

export interface PasswordOptions {
	length: number;
	lowercase?: boolean;
	uppercase?: boolean;
	digits?: boolean;
	symbols?: boolean;
	/** Leave out characters that are easy to confuse: O 0 I l 1. */
	excludeLookalikes?: boolean;
}

export const MIN_LENGTH = 4;
export const MAX_LENGTH = 128;
export const LOOKALIKES = 'O0Il1';

const CLASSES = {
	lowercase: 'abcdefghijklmnopqrstuvwxyz',
	uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
	digits: '0123456789',
	symbols: '!@#$%^&*()-_=+[]{};:,.<>?/~',
} as const;

export const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** The character classes selected by `options`, after removing look-alikes. */
export function characterClasses(options: PasswordOptions): string[] {
	const selected: string[] = [];
	for (const key of ['lowercase', 'uppercase', 'digits', 'symbols'] as const) {
		if (!options[key]) continue;
		const chars = options.excludeLookalikes
			? [...CLASSES[key]].filter((c) => !LOOKALIKES.includes(c)).join('')
			: CLASSES[key];
		selected.push(chars);
	}
	return selected;
}

/**
 * Uniform random integer in [0, max) for 1 ≤ max ≤ 256, using rejection sampling:
 * bytes that fall in the uneven tail are thrown away instead of wrapped (no modulo bias).
 */
export function randomInt(max: number, random: RandomBytes = cryptoRandom): number {
	if (!Number.isInteger(max) || max < 1 || max > 256)
		throw new Error('randomInt: max must be between 1 and 256.');
	const limit = 256 - (256 % max);
	for (let attempts = 0; attempts < 10_000; attempts++) {
		const byte = random(1)[0];
		if (byte !== undefined && byte < limit) return byte % max;
	}
	throw new Error('Random source did not produce a usable value.');
}

function validate(options: PasswordOptions): string[] {
	const { length } = options;
	if (!Number.isInteger(length) || length < MIN_LENGTH || length > MAX_LENGTH) {
		throw new Error(`Length must be a whole number between ${MIN_LENGTH} and ${MAX_LENGTH}.`);
	}
	const classes = characterClasses(options);
	if (classes.length === 0) throw new Error('Select at least one character type.');
	return classes;
}

/** Generate a password containing at least one character from every selected class. */
export function generatePassword(options: PasswordOptions, random: RandomBytes = cryptoRandom): string {
	const classes = validate(options);
	const pool = classes.join('');
	const pick = (chars: string) => chars[randomInt(chars.length, random)]!;
	const chars = classes.map(pick);
	while (chars.length < options.length) chars.push(pick(pool));
	// Fisher–Yates shuffle so the guaranteed characters are not always at the front.
	for (let i = chars.length - 1; i > 0; i--) {
		const j = randomInt(i + 1, random);
		[chars[i], chars[j]] = [chars[j]!, chars[i]!];
	}
	return chars.join('');
}

/** Entropy in bits: length × log2(pool size). */
export function entropyBits(options: PasswordOptions): number {
	const pool = validate(options).join('').length;
	return options.length * Math.log2(pool);
}

export function strengthLabel(bits: number): 'Very weak' | 'Weak' | 'Fair' | 'Strong' | 'Very strong' {
	if (bits < 28) return 'Very weak';
	if (bits < 36) return 'Weak';
	if (bits < 60) return 'Fair';
	if (bits < 128) return 'Strong';
	return 'Very strong';
}
