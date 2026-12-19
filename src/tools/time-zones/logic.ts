/** Time zone arithmetic on top of Intl. Pure: no DOM. Instants are milliseconds since the epoch. */

export interface WallTime {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	/** 0 = Sunday. */
	weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
	let f = formatters.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			weekday: 'short',
		});
		formatters.set(zone, f);
	}
	return f;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Whether `zone` is an IANA time zone this browser knows. */
export function isValidZone(zone: string): boolean {
	try {
		formatter(zone);
		return true;
	} catch {
		return false;
	}
}

/** The date and time on the wall clock in `zone` at `instant`. */
export function wallTime(zone: string, instant: number): WallTime {
	const parts: Record<string, string> = {};
	for (const part of formatter(zone).formatToParts(new Date(instant))) parts[part.type] = part.value;
	return {
		year: Number(parts.year),
		month: Number(parts.month),
		day: Number(parts.day),
		hour: Number(parts.hour) % 24,
		minute: Number(parts.minute),
		weekday: WEEKDAYS.indexOf(parts.weekday),
	};
}

/** Minutes `zone` is ahead of UTC at `instant` (e.g. 60 for Paris in winter). */
export function zoneOffset(zone: string, instant: number): number {
	const w = wallTime(zone, instant);
	const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
	return Math.round((asUtc - Math.floor(instant / 60000) * 60000) / 60000);
}

/**
 * The instant when the wall clock in `zone` shows `date` (YYYY-MM-DD) at `time` (HH:MM). A time
 * skipped by a daylight-saving change resolves to the moment after the change.
 */
export function zonedToInstant(date: string, time: string, zone: string): number {
	const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	const t = /^(\d{1,2}):(\d{2})/.exec(time);
	if (!d || !t) throw new Error('Enter a date and time.');
	const local = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
	let instant = local - zoneOffset(zone, local) * 60000;
	// A second pass settles times near a daylight-saving change.
	const second = local - zoneOffset(zone, instant) * 60000;
	if (second !== instant) {
		const w = wallTime(zone, second);
		instant = w.hour === Number(t[1]) && w.minute === Number(t[2]) ? second : Math.max(instant, second);
	}
	return instant;
}

/** "UTC+5:30", "UTC−3", "UTC". */
export function formatOffset(minutes: number): string {
	if (minutes === 0) return 'UTC';
	const sign = minutes > 0 ? '+' : '−';
	const abs = Math.abs(minutes);
	const h = Math.floor(abs / 60);
	const m = abs % 60;
	return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** The zone's short name at `instant` where the browser has one (e.g. "BST", "PDT"), else null. */
export function zoneAbbreviation(zone: string, instant: number): string | null {
	const name = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'short' })
		.formatToParts(new Date(instant))
		.find((p) => p.type === 'timeZoneName')?.value;
	return name && !/^(GMT|UTC)[+−-]/.test(name) ? name : null;
}

/** "Europe/London" → "London", "America/Argentina/Buenos_Aires" → "Buenos Aires". */
export function cityName(zone: string): string {
	return zone.split('/').at(-1)!.replace(/_/g, ' ');
}

/** Cities and names people search for that aren't in IANA zone names. */
export const ALIASES: Record<string, string> = {
	'san francisco': 'America/Los_Angeles',
	seattle: 'America/Los_Angeles',
	california: 'America/Los_Angeles',
	pacific: 'America/Los_Angeles',
	pst: 'America/Los_Angeles',
	mountain: 'America/Denver',
	mst: 'America/Denver',
	austin: 'America/Chicago',
	dallas: 'America/Chicago',
	houston: 'America/Chicago',
	central: 'America/Chicago',
	cst: 'America/Chicago',
	boston: 'America/New_York',
	washington: 'America/New_York',
	miami: 'America/New_York',
	atlanta: 'America/New_York',
	eastern: 'America/New_York',
	est: 'America/New_York',
	montreal: 'America/Toronto',
	'rio de janeiro': 'America/Sao_Paulo',
	edinburgh: 'Europe/London',
	manchester: 'Europe/London',
	uk: 'Europe/London',
	gmt: 'Etc/UTC',
	utc: 'Etc/UTC',
	geneva: 'Europe/Zurich',
	munich: 'Europe/Berlin',
	frankfurt: 'Europe/Berlin',
	hamburg: 'Europe/Berlin',
	barcelona: 'Europe/Madrid',
	milan: 'Europe/Rome',
	cet: 'Europe/Paris',
	'tel aviv': 'Asia/Jerusalem',
	'abu dhabi': 'Asia/Dubai',
	mumbai: 'Asia/Kolkata',
	delhi: 'Asia/Kolkata',
	'new delhi': 'Asia/Kolkata',
	bangalore: 'Asia/Kolkata',
	bengaluru: 'Asia/Kolkata',
	india: 'Asia/Kolkata',
	ist: 'Asia/Kolkata',
	beijing: 'Asia/Shanghai',
	shenzhen: 'Asia/Shanghai',
	china: 'Asia/Shanghai',
	osaka: 'Asia/Tokyo',
	japan: 'Asia/Tokyo',
	jst: 'Asia/Tokyo',
	canberra: 'Australia/Sydney',
	wellington: 'Pacific/Auckland',
	hanoi: 'Asia/Bangkok',
	saigon: 'Asia/Ho_Chi_Minh',
};

/** Zones matching `query` by city, region or alias; best matches first. */
export function searchZones(query: string, zones: readonly string[], limit = 8): string[] {
	const q = query.trim().toLowerCase().replace(/_/g, ' ');
	if (!q) return [];
	const scored = new Map<string, number>();
	const add = (zone: string, score: number) => {
		// Alias targets may be missing from the browser's list under an older name (Chrome lists
		// Asia/Calcutta, not Asia/Kolkata), so accept any zone the browser can format.
		if (zones.includes(zone) || isValidZone(zone)) scored.set(zone, Math.max(scored.get(zone) ?? 0, score));
	};
	for (const [alias, zone] of Object.entries(ALIASES)) {
		if (alias === q) add(zone, 4);
		else if (alias.startsWith(q)) add(zone, 2);
	}
	for (const zone of zones) {
		const city = cityName(zone).toLowerCase();
		const full = zone.toLowerCase().replace(/_/g, ' ');
		if (city === q) add(zone, 4);
		else if (city.startsWith(q)) add(zone, 3);
		else if (full.includes(q)) add(zone, 1);
	}
	return [...scored.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, limit)
		.map(([zone]) => zone);
}

export type HourKind = 'work' | 'edge' | 'night';

/** Working hours 9–17 on weekdays; 7–9 and 17–22 are at the edge of the day; the rest is night. */
export function hourKind(hour: number, weekday: number): HourKind {
	const weekend = weekday === 0 || weekday === 6;
	if (hour >= 9 && hour < 17 && !weekend) return 'work';
	if (hour >= 7 && hour < 22) return 'edge';
	return 'night';
}

export interface PlannerRow {
	zone: string;
	hours: {
		instant: number;
		hour: number;
		minute: number;
		weekday: number;
		dayShift: number;
		kind: HourKind;
	}[];
}

/**
 * The 24 hours of `date` in `baseZone`, as each zone sees them. `dayShift` is −1, 0 or 1 when the
 * hour falls on the day before, the same day or the day after the base zone's date.
 */
export function plannerRows(date: string, baseZone: string, zones: readonly string[]): PlannerRow[] {
	const start = zonedToInstant(date, '00:00', baseZone);
	const instants = Array.from({ length: 24 }, (_, i) => start + i * 3600000);
	const [y, m, d] = date.split('-').map(Number);
	const baseDay = Date.UTC(y, m - 1, d);
	return zones.map((zone) => ({
		zone,
		hours: instants.map((instant) => {
			const w = wallTime(zone, instant);
			const dayShift = Math.round((Date.UTC(w.year, w.month - 1, w.day) - baseDay) / 86400000);
			return {
				instant,
				hour: w.hour,
				minute: w.minute,
				weekday: w.weekday,
				dayShift,
				kind: hourKind(w.hour, w.weekday),
			};
		}),
	}));
}

/** Indexes of the hours that are working hours in every row. */
export function sharedWorkingHours(rows: PlannerRow[]): number[] {
	if (!rows.length) return [];
	return rows[0].hours.map((_, i) => i).filter((i) => rows.every((row) => row.hours[i].kind === 'work'));
}
