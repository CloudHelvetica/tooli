/** Calendar arithmetic on plain dates ("YYYY-MM-DD"), free of time zones. Pure: no DOM. */

const DAY = 86400000;

/** Days since 1970-01-01 for a "YYYY-MM-DD" date. Throws for anything else. */
export function toDays(date: string): number {
	const m = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(date.trim());
	if (!m) throw new Error('Enter a date.');
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const ms = Date.UTC(y, mo - 1, d);
	const check = new Date(ms);
	if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d)
		throw new Error(`${date} isn’t a real date.`);
	return Math.round(ms / DAY);
}

export function fromDays(days: number): string {
	return new Date(days * DAY).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(days: number): number {
	return (((days + 4) % 7) + 7) % 7;
}

const isWorkday = (days: number) => weekday(days) !== 0 && weekday(days) !== 6;

function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Add months, keeping the day of the month where it exists (31 Jan + 1 month = 28 or 29 Feb). */
export function addMonths(date: string, months: number): string {
	const d = new Date(toDays(date) * DAY);
	const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
	const year = Math.floor(total / 12);
	const month = total - year * 12;
	const day = Math.min(d.getUTCDate(), daysInMonth(year, month));
	return fromDays(Math.round(Date.UTC(year, month, day) / DAY));
}

/** Working days (Monday–Friday, less any holidays) from `from` up to and including `to`. */
export function countWorkdays(from: number, to: number, holidays: ReadonlySet<number> = new Set()): number {
	if (to < from) return -countWorkdays(to, from, holidays);
	const full = Math.floor((to - from + 1) / 7);
	let count = full * 5;
	for (let d = from + full * 7; d <= to; d++) if (isWorkday(d)) count++;
	for (const h of holidays) if (h >= from && h <= to && isWorkday(h)) count--;
	return count;
}

export interface Difference {
	/** Signed: negative when the end is before the start. */
	totalDays: number;
	years: number;
	months: number;
	days: number;
	weeks: number;
	weekRemainder: number;
	workdays: number;
	weekendDays: number;
	hours: number;
}

/**
 * The time between two dates. With `includeEnd`, the end date counts as a whole day (so Monday to
 * Friday is 5 days, not 4), as when counting days of leave.
 */
export function difference(
	start: string,
	end: string,
	includeEnd = false,
	holidays: ReadonlySet<number> = new Set(),
): Difference {
	let a = toDays(start);
	let b = toDays(end);
	const sign = b < a ? -1 : 1;
	if (sign < 0) [a, b] = [b, a];
	const last = b;
	if (includeEnd) b += 1;
	const total = b - a;

	// Whole calendar months first, then the days left over.
	const startDate = fromDays(a);
	const da = new Date(a * DAY);
	const db = new Date(b * DAY);
	let months = (db.getUTCFullYear() - da.getUTCFullYear()) * 12 + (db.getUTCMonth() - da.getUTCMonth());
	if (toDays(addMonths(startDate, months)) > b) months--;
	const days = b - toDays(addMonths(startDate, months));

	const workdays = total > 0 ? countWorkdays(a, includeEnd ? last : b - 1, holidays) : 0;
	return {
		totalDays: sign * total,
		years: Math.floor(months / 12),
		months: months % 12,
		days,
		weeks: Math.floor(total / 7),
		weekRemainder: total % 7,
		workdays,
		weekendDays: total - workdays - [...holidays].filter((h) => h >= a && h < b && isWorkday(h)).length,
		hours: total * 24,
	};
}

export type Unit = 'days' | 'weeks' | 'months' | 'years' | 'workdays';

/** Move `date` by `amount` units (negative to go back). Working days skip weekends and holidays. */
export function addToDate(
	date: string,
	amount: number,
	unit: Unit,
	holidays: ReadonlySet<number> = new Set(),
): string {
	if (!Number.isInteger(amount)) throw new Error('Enter a whole number.');
	const days = toDays(date);
	switch (unit) {
		case 'days':
			return fromDays(days + amount);
		case 'weeks':
			return fromDays(days + amount * 7);
		case 'months':
			return addMonths(date, amount);
		case 'years':
			return addMonths(date, amount * 12);
		case 'workdays': {
			const step = amount < 0 ? -1 : 1;
			let d = days;
			for (let left = Math.abs(amount); left > 0;) {
				d += step;
				if (isWorkday(d) && !holidays.has(d)) left--;
			}
			return fromDays(d);
		}
	}
}

/** Read holiday dates, one per line or separated by commas; returns them and any that aren't dates. */
export function parseHolidays(text: string): { days: Set<number>; invalid: string[] } {
	const days = new Set<number>();
	const invalid: string[] = [];
	for (const item of text
		.split(/[\n,;]+/)
		.map((s) => s.trim())
		.filter(Boolean)) {
		try {
			days.add(toDays(item));
		} catch {
			invalid.push(item);
		}
	}
	return { days, invalid };
}

/** "2 years, 3 months and 1 day". */
export function describeParts(parts: [number, string][]): string {
	const shown = parts
		.filter(([n]) => n !== 0)
		.map(([n, unit]) => `${n.toLocaleString('en')} ${unit}${n === 1 ? '' : 's'}`);
	if (!shown.length) return 'Same day';
	return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** ISO 8601 week number and the year it belongs to. */
export function isoWeek(date: string): { week: number; year: number } {
	const days = toDays(date);
	const thursday = days - ((weekday(days) + 6) % 7) + 3;
	const year = new Date(thursday * DAY).getUTCFullYear();
	const firstThursday = toDays(`${year}-01-04`);
	const week1Monday = firstThursday - ((weekday(firstThursday) + 6) % 7);
	return { week: Math.floor((thursday - week1Monday) / 7) + 1, year };
}
