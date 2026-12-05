export type Unit = 'seconds' | 'milliseconds' | 'microseconds' | 'nanoseconds';

export interface Parsed {
	/** Milliseconds since the Unix epoch. */
	ms: number;
	/** How the input was interpreted. */
	detected: Unit | 'date';
}

/** Largest magnitude a JavaScript Date can represent (±100 million days). */
const MAX_MS = 8.64e15;

/**
 * Guess the unit of a numeric timestamp from its magnitude. The cut-offs keep
 * every unit unambiguous for dates between roughly 1973 and 5138.
 */
export function detectUnit(value: number): Unit {
	const abs = Math.abs(value);
	if (abs < 1e11) return 'seconds';
	if (abs < 1e14) return 'milliseconds';
	if (abs < 1e17) return 'microseconds';
	return 'nanoseconds';
}

const PER_MS: Record<Unit, number> = {
	seconds: 0.001,
	milliseconds: 1,
	microseconds: 1e3,
	nanoseconds: 1e6,
};

/** Parse a Unix timestamp (any of four units) or a date string into epoch milliseconds. */
export function parseInput(input: string): Parsed {
	const text = input.trim();
	if (!text) throw new Error('Enter a Unix timestamp or a date, e.g. 1700000000 or 2023-11-14T22:13:20Z.');

	const numeric = text.replace(/[_,](?=\d)/g, '');
	if (/^[+-]?\d+(\.\d+)?$/.test(numeric)) {
		const value = Number(numeric);
		const detected = detectUnit(value);
		let ms: number;
		if (/^[+-]?\d+$/.test(numeric) && detected !== 'seconds') {
			// BigInt keeps nanosecond inputs exact before scaling down.
			const scale = BigInt(PER_MS[detected]);
			const big = BigInt(numeric);
			ms = Number(big / scale) + Number(big % scale) / PER_MS[detected];
		} else {
			ms = value / PER_MS[detected];
		}
		ms = Math.round(ms * 1000) / 1000;
		if (Math.abs(ms) > MAX_MS) throw new Error('That timestamp is outside the range a date can represent.');
		return { ms, detected };
	}

	const ms = Date.parse(text);
	if (Number.isNaN(ms)) {
		throw new Error(
			`Could not read "${text}" as a timestamp or date. Try 1700000000 or 2023-11-14 22:13:20.`,
		);
	}
	return { ms, detected: 'date' };
}

/** Describe what `parseInput` detected, for display. */
export function describeDetected(detected: Parsed['detected']): string {
	return detected === 'date' ? 'Date string' : `Unix ${detected}`;
}

const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
	['second', 60],
	['minute', 60],
	['hour', 24],
	['day', 30.436875],
	['month', 12],
	['year', Infinity],
];

/** "3 hours ago" / "in 2 days", relative to `now`. */
export function relativeTime(ms: number, now: number, locale: string | undefined = 'en'): string {
	const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
	let value = (ms - now) / 1000;
	for (const [unit, size] of STEPS) {
		if (Math.abs(value) < size) return format.format(Math.trunc(value), unit);
		value /= size;
	}
	return '';
}

/** ISO 8601 week number and week-year for a calendar date (month is 1-based). */
export function isoWeek(year: number, month: number, day: number): { week: number; year: number } {
	const date = new Date(Date.UTC(year, month - 1, day));
	// Shift to the Thursday of this week: it decides which year the week belongs to.
	const weekday = date.getUTCDay() || 7;
	date.setUTCDate(date.getUTCDate() + 4 - weekday);
	const weekYear = date.getUTCFullYear();
	const yearStart = Date.UTC(weekYear, 0, 1);
	return { week: Math.ceil(((date.getTime() - yearStart) / 86400000 + 1) / 7), year: weekYear };
}

export interface Formats {
	seconds: string;
	millis: string;
	iso: string;
	local: string;
	utc: string;
	relative: string;
	week: string;
}

export interface FormatOptions {
	locale?: string;
	/** IANA zone for the "local" outputs; defaults to the runtime's zone. */
	timeZone?: string;
}

/** Every representation shown by the tool. `now` is injected so results are testable. */
export function formatAll(ms: number, now: number, options: FormatOptions = {}): Formats {
	const { locale, timeZone } = options;
	const date = new Date(ms);
	if (Number.isNaN(date.getTime()))
		throw new Error('That timestamp is outside the range a date can represent.');

	// Calendar date in the target zone, for weekday and week number.
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		era: 'short',
	}).formatToParts(date);
	const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	const bce = parts.find((p) => p.type === 'era')?.value === 'BC';
	const week = isoWeek(bce ? 1 - part('year') : part('year'), part('month'), part('day'));
	const weekday = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long' }).format(date);

	return {
		seconds: String(Math.floor(ms / 1000)),
		millis: String(Math.floor(ms)),
		iso: date.toISOString(),
		local: new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'full', timeStyle: 'long' }).format(date),
		utc: date.toUTCString(),
		relative: relativeTime(ms, now, locale),
		week: `${weekday}, week ${week.week} of ${week.year}`,
	};
}
