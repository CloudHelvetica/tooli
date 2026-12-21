/**
 * Standard 5-field cron (minute hour day-of-month month day-of-week):
 * parsing and next-run computation. No seconds or years, no Quartz extras.
 */

interface FieldSpec {
	name: string;
	min: number;
	max: number;
	names?: readonly string[];
	/** Value of the first entry in `names`. */
	nameBase?: number;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

const FIELDS: readonly FieldSpec[] = [
	{ name: 'Minute', min: 0, max: 59 },
	{ name: 'Hour', min: 0, max: 23 },
	{ name: 'Day-of-month', min: 1, max: 31 },
	{ name: 'Month', min: 1, max: 12, names: MONTHS, nameBase: 1 },
	{ name: 'Day-of-week', min: 0, max: 7, names: DAYS, nameBase: 0 },
];

const MACROS: Record<string, string> = {
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *',
	'@monthly': '0 0 1 * *',
	'@weekly': '0 0 * * 0',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@hourly': '0 * * * *',
};

export interface CronSchedule {
	minutes: Set<number>;
	hours: Set<number>;
	daysOfMonth: Set<number>;
	months: Set<number>;
	/** 0 = Sunday … 6 = Saturday. */
	daysOfWeek: Set<number>;
	/** False when the field starts with `*` (plain or stepped), which changes how the two day fields combine. */
	domRestricted: boolean;
	dowRestricted: boolean;
}

/** Replace `@daily`-style shortcuts with their 5-field equivalent and tidy whitespace. */
export function expandMacro(expression: string): string {
	const trimmed = expression.trim().replace(/\s+/g, ' ');
	return MACROS[trimmed.toLowerCase()] ?? trimmed;
}

function parseValue(token: string, spec: FieldSpec): number {
	if (/^\d+$/.test(token)) {
		const n = Number(token);
		if (n < spec.min || n > spec.max) {
			throw new Error(`${spec.name} field: ${token} is out of range (${spec.min}–${spec.max}).`);
		}
		return n;
	}
	const index = spec.names?.indexOf(token.toUpperCase()) ?? -1;
	if (index === -1) throw new Error(`${spec.name} field: "${token}" is not a valid value.`);
	return index + (spec.nameBase ?? 0);
}

function parseField(field: string, spec: FieldSpec): Set<number> {
	const values = new Set<number>();
	for (const part of field.split(',')) {
		if (!part) throw new Error(`${spec.name} field: empty list item in "${field}".`);
		const [range = '', stepText, ...extra] = part.split('/');
		if (extra.length) throw new Error(`${spec.name} field: "${part}" has more than one "/".`);
		let step = 1;
		if (stepText !== undefined) {
			if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
				throw new Error(`${spec.name} field: step in "${part}" must be a positive number.`);
			}
			step = Number(stepText);
		}

		let start: number;
		let end: number;
		if (range === '*' || range === '?') {
			start = spec.min;
			// Day-of-week allows 7 as an alias for Sunday; `*` should not count it twice.
			end = spec.name === 'Day-of-week' ? 6 : spec.max;
		} else if (range.includes('-')) {
			const [from = '', to = '', ...rest] = range.split('-');
			if (rest.length) throw new Error(`${spec.name} field: "${range}" is not a valid range.`);
			start = parseValue(from, spec);
			end = parseValue(to, spec);
			if (start > end) throw new Error(`${spec.name} field: range "${range}" runs backwards.`);
		} else {
			start = parseValue(range, spec);
			// "5/15" means "from 5, every 15".
			end = stepText === undefined ? start : spec.max;
		}
		for (let v = start; v <= end; v += step) values.add(v);
	}
	return values;
}

/** Parse a 5-field cron expression (or an `@daily`-style macro). Throws with a field-specific message. */
export function parseCron(expression: string): CronSchedule {
	const expanded = expandMacro(expression);
	if (!expanded) throw new Error('Enter a cron expression, e.g. */15 9-17 * * 1-5.');
	if (expanded.startsWith('@'))
		throw new Error(`Unknown shortcut "${expanded}". Try @hourly, @daily or @weekly.`);
	const parts = expanded.split(' ');
	if (parts.length !== 5) {
		throw new Error(
			`Expected 5 fields (minute hour day-of-month month day-of-week) but found ${parts.length}.`,
		);
	}
	const [minutes, hours, daysOfMonth, months, rawDow] = parts.map((part, i) =>
		parseField(part, FIELDS[i]!),
	) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
	const daysOfWeek = new Set([...rawDow].map((d) => d % 7));
	const isStar = (field: string) => field.startsWith('*') || field === '?';
	return {
		minutes,
		hours,
		daysOfMonth,
		months,
		daysOfWeek,
		domRestricted: !isStar(parts[2]!),
		dowRestricted: !isStar(parts[4]!),
	};
}

function dayMatches(schedule: CronSchedule, day: number, weekday: number): boolean {
	const dom = schedule.daysOfMonth.has(day);
	const dow = schedule.daysOfWeek.has(weekday);
	// Classic cron quirk: when both day fields are restricted, either one matching is enough.
	return schedule.domRestricted && schedule.dowRestricted ? dom || dow : dom && dow;
}

export interface NextRunOptions {
	/** Interpret the schedule in UTC instead of the runtime's local time zone. */
	utc?: boolean;
}

/** How far ahead to search before deciding the schedule never fires (covers the 8-year leap-day gap). */
const SEARCH_YEARS = 10;

/**
 * The next `count` times the expression fires strictly after `from`.
 * Throws if it never fires (e.g. `0 0 31 2 *`).
 */
export function nextRuns(expression: string, from: Date, count = 5, options: NextRunOptions = {}): Date[] {
	const schedule = parseCron(expression);
	const utc = options.utc ?? false;
	if (Number.isNaN(from.getTime())) throw new Error('Start date is not valid.');

	// `clock` is a wall-clock counter stored as a UTC date, so stepping never trips over DST.
	let clock = utc
		? new Date(
				Date.UTC(
					from.getUTCFullYear(),
					from.getUTCMonth(),
					from.getUTCDate(),
					from.getUTCHours(),
					from.getUTCMinutes(),
				),
			)
		: new Date(
				Date.UTC(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), from.getMinutes()),
			);
	const limit = clock.getUTCFullYear() + SEARCH_YEARS;
	const runs: Date[] = [];
	let last = from.getTime();

	while (runs.length < count) {
		const y = clock.getUTCFullYear();
		const mo = clock.getUTCMonth();
		const d = clock.getUTCDate();
		const h = clock.getUTCHours();
		const mi = clock.getUTCMinutes();
		if (y > limit) {
			if (runs.length) break;
			throw new Error('This expression never runs (no matching date in the next 10 years).');
		}
		if (!schedule.months.has(mo + 1)) {
			clock = new Date(Date.UTC(y, mo + 1, 1));
		} else if (!dayMatches(schedule, d, clock.getUTCDay())) {
			clock = new Date(Date.UTC(y, mo, d + 1));
		} else if (!schedule.hours.has(h)) {
			clock = new Date(Date.UTC(y, mo, d, h + 1));
		} else {
			if (schedule.minutes.has(mi)) {
				const run = utc ? new Date(clock) : new Date(y, mo, d, h, mi);
				// Skip wall-clock times that do not exist (DST gap) or that we already passed (DST overlap).
				const real = utc || (run.getHours() === h && run.getMinutes() === mi);
				if (real && run.getTime() > last) {
					runs.push(run);
					last = run.getTime();
				}
			}
			clock = new Date(clock.getTime() + 60_000);
		}
	}
	return runs;
}

export interface CalendarDay {
	/** 1–31. */
	day: number;
	/** 0 = Sunday … 6 = Saturday. */
	weekday: number;
	/** Every run that day, in order. */
	runs: Date[];
}

/**
 * Every day of a month (`month` is 0–11) with the times the expression fires on it. Times a clock
 * change skips are left out; times it repeats are listed once, as in `nextRuns`.
 */
export function monthRuns(
	expression: string,
	year: number,
	month: number,
	options: NextRunOptions = {},
): CalendarDay[] {
	const schedule = parseCron(expression);
	const utc = options.utc ?? false;
	const hours = [...schedule.hours].sort((a, b) => a - b);
	const minutes = [...schedule.minutes].sort((a, b) => a - b);
	const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	return Array.from({ length: days }, (_, i) => {
		const day = i + 1;
		const weekday = new Date(Date.UTC(year, month, day)).getUTCDay();
		const runs: Date[] = [];
		if (schedule.months.has(month + 1) && dayMatches(schedule, day, weekday)) {
			for (const h of hours) {
				for (const mi of minutes) {
					const run = utc ? new Date(Date.UTC(year, month, day, h, mi)) : new Date(year, month, day, h, mi);
					if (utc || (run.getHours() === h && run.getMinutes() === mi)) runs.push(run);
				}
			}
		}
		return { day, weekday, runs };
	});
}
