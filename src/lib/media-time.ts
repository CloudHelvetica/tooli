/**
 * Time maths for the audio and video tools: reading and writing times such as "1:02.5", and
 * keeping a trim range (start and end handles) valid. Pure: no DOM.
 */

export interface TimeRange {
	/** Seconds from the start of the media. */
	start: number;
	/** Seconds from the start of the media; always after `start`. */
	end: number;
}

/** The shortest range the handles can select, in seconds. */
export const MIN_RANGE = 0.1;

/**
 * Seconds as m:ss.cc, or h:mm:ss.cc from an hour: formatTime(62.5) → "1:02.50".
 * `digits` is the number of decimals (0–3). Negative times are shown as 0.
 */
export function formatTime(seconds: number, digits = 2): string {
	const places = Math.max(0, Math.min(3, Math.round(digits)));
	const scale = 10 ** places;
	// Round once, on the smallest unit shown, so 59.999 becomes 1:00.00 rather than 0:60.00.
	const total = Math.round((Number.isFinite(seconds) ? Math.max(0, seconds) : 0) * scale);
	const fraction = total % scale;
	const whole = (total - fraction) / scale;
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = whole % 60;
	const tail = places ? `.${String(fraction).padStart(places, '0')}` : '';
	const ss = String(s).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}${tail}` : `${m}:${ss}${tail}`;
}

/** A length of time in words: "0.8 s", "12.5 s", "1 min 5 s", "1 h 2 min". */
export function formatLength(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '—';
	if (seconds < 60) {
		const rounded = seconds < 10 ? Math.round(seconds * 100) / 100 : Math.round(seconds * 10) / 10;
		return `${rounded} s`;
	}
	const whole = Math.round(seconds);
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = whole % 60;
	if (h) return m ? `${h} h ${m} min` : `${h} h`;
	return s ? `${m} min ${s} s` : `${m} min`;
}

/**
 * Read a time typed by a person: "90", "90.5", "1:30", "1:30.25", "1:02:03.5", "1m30s", "2.5s".
 * A comma works as the decimal mark too. Throws a readable error for anything else.
 */
export function parseTime(text: string): number {
	const value = text.trim().replace(',', '.');
	if (!value) throw new Error('Enter a time, such as 1:30 or 90.5.');
	const units =
		/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in)?)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/i.exec(value);
	if (units && /[hms]/i.test(value)) {
		const [, h = '0', m = '0', s = '0'] = units;
		return Number(h) * 3600 + Number(m) * 60 + Number(s);
	}
	const parts = value.split(':');
	if (
		parts.length > 3 ||
		!parts.every((part, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(part))
	) {
		throw new Error(`"${text.trim()}" isn't a time. Use seconds (90.5) or minutes and seconds (1:30.5).`);
	}
	const numbers = parts.map(Number);
	// Every part but the first must stay below 60: 1:75 is almost certainly a typo.
	if (numbers.slice(1).some((n) => n >= 60)) {
		throw new Error(`"${text.trim()}" has more than 59 minutes or seconds in a part.`);
	}
	return numbers.reduce((total, n) => total * 60 + n, 0);
}

/** Keep a value within [min, max]. */
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Make a range valid for media of `duration` seconds: inside [0, duration], in order and at least
 * `minLength` long (or the whole media, if it is shorter than that).
 */
export function clampRange(range: TimeRange, duration: number, minLength = MIN_RANGE): TimeRange {
	const total = Math.max(0, duration);
	const length = Math.min(minLength, total);
	let start = clamp(Number.isFinite(range.start) ? range.start : 0, 0, total);
	let end = clamp(Number.isFinite(range.end) ? range.end : total, 0, total);
	if (end < start) [start, end] = [end, start];
	if (end - start < length) {
		end = Math.min(total, start + length);
		start = Math.max(0, end - length);
	}
	return { start, end };
}

/**
 * Move one handle to `time`. The handle stops `minLength` before the other one rather than
 * pushing it, so dragging never changes the other end.
 */
export function moveHandle(
	range: TimeRange,
	handle: 'start' | 'end',
	time: number,
	duration: number,
	minLength = MIN_RANGE,
): TimeRange {
	const length = Math.min(minLength, duration);
	if (handle === 'start') return { start: clamp(time, 0, range.end - length), end: range.end };
	return { start: range.start, end: clamp(time, range.start + length, duration) };
}

/** The time under a pointer at `x` on a track that starts at `left` and is `width` pixels wide. */
export function timeAtPosition(x: number, left: number, width: number, duration: number): number {
	if (width <= 0 || duration <= 0) return 0;
	return clamp(((x - left) / width) * duration, 0, duration);
}

/** Where `time` falls on the track, as a percentage (0–100). */
export function percentAt(time: number, duration: number): number {
	if (duration <= 0) return 0;
	return clamp((time / duration) * 100, 0, 100);
}

/**
 * How far a key press moves a handle, in seconds, or null for keys that don't. Arrows move one
 * frame (or a tenth of a second when the frame rate is unknown), Shift+arrow a second, Page Up and
 * Down a tenth of the media (at least 5 s).
 */
export function keyStep(
	key: string,
	shift: boolean,
	duration: number,
	frameRate?: number | null,
): number | null {
	const fine = frameRate && frameRate > 0 ? 1 / frameRate : 0.1;
	const coarse = Math.max(5, duration / 10);
	switch (key) {
		case 'ArrowLeft':
		case 'ArrowDown':
			return -(shift ? 1 : fine);
		case 'ArrowRight':
		case 'ArrowUp':
			return shift ? 1 : fine;
		case 'PageDown':
			return -coarse;
		case 'PageUp':
			return coarse;
		case 'Home':
			return -Infinity;
		case 'End':
			return Infinity;
		default:
			return null;
	}
}

/** `count` evenly spaced times for thumbnails: the middle of each equal slice of the media. */
export function thumbnailTimes(duration: number, count: number, first = 0): number[] {
	if (!(duration > 0) || count < 1) return [];
	const span = duration - first;
	return Array.from({ length: count }, (_, i) => first + ((i + 0.5) * span) / count);
}

/** A default selection for a newly opened file: the whole of it, or its first `max` seconds. */
export function initialRange(duration: number, max = Infinity): TimeRange {
	return clampRange({ start: 0, end: Math.min(duration, max) }, duration);
}
