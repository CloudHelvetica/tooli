const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const PREFIXES: Record<number, string> = { 2: '0b', 8: '0o', 16: '0x' };

function assertBase(base: number): void {
	if (!Number.isInteger(base) || base < 2 || base > 36) {
		throw new Error('Base must be a whole number from 2 to 36.');
	}
}

/**
 * Parse an integer written in `base` (2–36) to a BigInt of any size.
 * Spaces and underscores are ignored, a leading `-`/`+` sign is allowed, and the
 * matching `0b` / `0o` / `0x` prefix is skipped. Returns `null` for blank input.
 */
export function parseNumber(text: string, base: number): bigint | null {
	assertBase(base);
	let digits = text.replace(/[\s_]/g, '').toLowerCase();
	if (digits === '') return null;

	let negative = false;
	const sign = digits[0];
	if (sign === '-' || sign === '+' || sign === '−') {
		negative = sign !== '+';
		digits = digits.slice(1);
	}
	const prefix = PREFIXES[base];
	if (prefix && digits.startsWith(prefix)) digits = digits.slice(prefix.length);
	if (digits === '') throw new Error('Enter at least one digit.');

	const radix = BigInt(base);
	let value = 0n;
	for (const char of digits) {
		const digit = DIGITS.indexOf(char);
		if (digit < 0 || digit >= base) {
			throw new Error(`"${char}" is not a valid digit in base ${base}.`);
		}
		value = value * radix + BigInt(digit);
	}
	return negative ? -value : value;
}

/** Write a BigInt in `base` (2–36), lowercase unless `uppercase` is set. */
export function formatNumber(value: bigint, base: number, uppercase = false): string {
	assertBase(base);
	const text = value.toString(base);
	return uppercase ? text.toUpperCase() : text;
}

/** Convert directly between two bases. Blank input gives a blank result. */
export function convertBase(text: string, from: number, to: number, uppercase = false): string {
	const value = parseNumber(text, from);
	return value === null ? '' : formatNumber(value, to, uppercase);
}
