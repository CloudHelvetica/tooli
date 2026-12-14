/**
 * Excel number formats: which ones are dates, Excel serial numbers ⇄ calendar dates (1900 and
 * 1904 date systems, including Excel's fictitious 29 February 1900), and rendering a number the
 * way Excel displays it ("#,##0.00", "0%", "yyyy-mm-dd hh:mm", "[h]:mm", "# ?/?"…). Pure.
 */

/** Built-in formats Excel doesn't write into styles.xml. Locale-dependent dates use ISO order. */
export const BUILTIN_FORMATS: Record<number, string> = {
	0: 'General',
	1: '0',
	2: '0.00',
	3: '#,##0',
	4: '#,##0.00',
	5: '"$"#,##0_);\\("$"#,##0\\)',
	6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
	7: '"$"#,##0.00_);\\("$"#,##0.00\\)',
	8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
	9: '0%',
	10: '0.00%',
	11: '0.00E+00',
	12: '# ?/?',
	13: '# ??/??',
	14: 'yyyy-mm-dd',
	15: 'd-mmm-yy',
	16: 'd-mmm',
	17: 'mmm-yy',
	18: 'h:mm AM/PM',
	19: 'h:mm:ss AM/PM',
	20: 'h:mm',
	21: 'h:mm:ss',
	22: 'yyyy-mm-dd h:mm',
	27: 'yyyy-mm-dd',
	30: 'yyyy-mm-dd',
	36: 'yyyy-mm-dd',
	37: '#,##0_);(#,##0)',
	38: '#,##0_);[Red](#,##0)',
	39: '#,##0.00_);(#,##0.00)',
	40: '#,##0.00_);[Red](#,##0.00)',
	41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
	42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
	43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
	44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
	45: 'mm:ss',
	46: '[h]:mm:ss',
	47: 'mm:ss.0',
	48: '##0.0E+0',
	49: '@',
	50: 'yyyy-mm-dd',
	57: 'yyyy-mm-dd',
	58: 'yyyy-mm-dd',
};

// ---------------------------------------------------------------------------------------------
// Tokens

type Token =
	| { type: 'lit'; text: string }
	| { type: 'digit'; ch: '0' | '#' | '?' }
	| { type: 'point' }
	| { type: 'comma' }
	| { type: 'percent' }
	| { type: 'exp'; plus: boolean }
	| { type: 'slash' }
	| { type: 'text' }
	| { type: 'general' }
	| { type: 'date'; text: string }
	| { type: 'elapsed'; unit: 'h' | 'm' | 's'; width: number }
	| { type: 'ampm'; text: string }
	| { type: 'subsec'; digits: number };

interface Section {
	tokens: Token[];
	condition?: { op: string; value: number };
	isDate: boolean;
}

const DATE_LETTERS = /[yYmMdDhHsSeEbBgG]/;

/** Split a format into its `;`-separated sections, ignoring `;` inside quotes, brackets and escapes. */
export function splitSections(code: string): string[] {
	const sections: string[] = [];
	let current = '';
	for (let i = 0; i < code.length; i++) {
		const c = code.charAt(i);
		if (c === '"') {
			const end = code.indexOf('"', i + 1);
			const stop = end < 0 ? code.length : end + 1;
			current += code.slice(i, stop);
			i = stop - 1;
		} else if (c === '[') {
			const end = code.indexOf(']', i + 1);
			const stop = end < 0 ? code.length : end + 1;
			current += code.slice(i, stop);
			i = stop - 1;
		} else if (c === '\\' || c === '_' || c === '*') {
			current += code.slice(i, i + 2);
			i++;
		} else if (c === ';') {
			sections.push(current);
			current = '';
		} else current += c;
	}
	sections.push(current);
	return sections;
}

function tokenize(section: string): Section {
	const tokens: Token[] = [];
	let condition: Section['condition'];
	const lit = (text: string) => {
		const last = tokens[tokens.length - 1];
		if (last?.type === 'lit') last.text += text;
		else tokens.push({ type: 'lit', text });
	};
	let i = 0;
	while (i < section.length) {
		const c = section.charAt(i);
		const rest = section.slice(i);
		if (c === '"') {
			const end = section.indexOf('"', i + 1);
			lit(section.slice(i + 1, end < 0 ? section.length : end));
			i = end < 0 ? section.length : end + 1;
		} else if (c === '\\') {
			lit(section.charAt(i + 1));
			i += 2;
		} else if (c === '_') {
			lit(' ');
			i += 2;
		} else if (c === '*') {
			i += 2; // fill character: repeated to the column width, which a text export doesn't have
		} else if (c === '[') {
			const end = section.indexOf(']', i);
			const inner = section.slice(i + 1, end < 0 ? section.length : end);
			i = end < 0 ? section.length : end + 1;
			const elapsed = /^(h+|m+|s+)$/i.exec(inner);
			const cond = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+(?:E[+-]?\d+)?)$/i.exec(inner);
			if (elapsed) {
				const unit = inner.charAt(0).toLowerCase() as 'h' | 'm' | 's';
				tokens.push({ type: 'elapsed', unit, width: inner.length });
			} else if (cond) condition = { op: cond[1]!, value: Number(cond[2]) };
			else if (inner.startsWith('$')) {
				// [$€-407]: a currency symbol, then a locale; [$-409] is a locale alone.
				const dash = inner.indexOf('-');
				lit(inner.slice(1, dash < 0 ? undefined : dash));
			}
			// Colours ([Red], [Color 10]) and [DBNum…] change nothing in plain text.
		} else if (/^general/i.test(rest)) {
			tokens.push({ type: 'general' });
			i += 7;
		} else if (/^(am\/pm|a\/p)/i.test(rest)) {
			const text = /^(am\/pm|a\/p)/i.exec(rest)![0];
			tokens.push({ type: 'ampm', text });
			i += text.length;
		} else if (c === '0' || c === '#' || c === '?') {
			tokens.push({ type: 'digit', ch: c });
			i++;
		} else if (c === '.') {
			// After seconds, ".00" is fractions of a second.
			const zeros = /^\.(0+)/.exec(rest);
			const prev = [...tokens].reverse().find((t) => t.type !== 'lit');
			const afterSeconds =
				(prev?.type === 'date' && /^s/i.test(prev.text)) || (prev?.type === 'elapsed' && prev.unit === 's');
			if (zeros && afterSeconds) {
				tokens.push({ type: 'subsec', digits: zeros[1]!.length });
				i += zeros[0].length;
			} else {
				tokens.push({ type: 'point' });
				i++;
			}
		} else if (c === ',') {
			tokens.push({ type: 'comma' });
			i++;
		} else if (c === '%') {
			tokens.push({ type: 'percent' });
			i++;
		} else if ((c === 'E' || c === 'e') && /^[eE][+-]/.test(rest) && tokens.some((t) => t.type === 'digit')) {
			tokens.push({ type: 'exp', plus: section.charAt(i + 1) === '+' });
			i += 2;
		} else if (c === '/') {
			tokens.push({ type: 'slash' });
			i++;
		} else if (c === '@') {
			tokens.push({ type: 'text' });
			i++;
		} else if (DATE_LETTERS.test(c)) {
			let j = i + 1;
			while (j < section.length && section.charAt(j).toLowerCase() === c.toLowerCase()) j++;
			tokens.push({ type: 'date', text: section.slice(i, j) });
			i = j;
		} else {
			lit(c);
			i++;
		}
	}
	const isDate = tokens.some((t) => t.type === 'date' || t.type === 'elapsed' || t.type === 'ampm');
	// Outside dates, a slash between digits is a fraction; anywhere else it is literal text.
	if (isDate) {
		for (let n = 0; n < tokens.length; n++) {
			const t = tokens[n]!;
			if (t.type === 'slash') tokens[n] = { type: 'lit', text: '/' };
			else if (t.type === 'digit') tokens[n] = { type: 'lit', text: t.ch === '?' ? ' ' : t.ch };
			else if (t.type === 'point') tokens[n] = { type: 'lit', text: '.' };
			else if (t.type === 'comma') tokens[n] = { type: 'lit', text: ',' };
		}
	}
	return { tokens, condition, isDate };
}

const sectionCache = new Map<string, Section[]>();

function sections(code: string): Section[] {
	let parsed = sectionCache.get(code);
	if (!parsed) {
		parsed = splitSections(code).map(tokenize);
		if (sectionCache.size > 500) sectionCache.clear();
		sectionCache.set(code, parsed);
	}
	return parsed;
}

/** Whether a number format shows a date or time (judged by its first section, as Excel does). */
export function isDateFormat(code: string): boolean {
	return sections(code)[0]?.isDate ?? false;
}

/** What a date format shows: a date, a time of day, both, or an elapsed duration. */
export function dateKind(code: string): 'date' | 'time' | 'datetime' | 'duration' {
	const tokens = sections(code)[0]?.tokens ?? [];
	if (tokens.some((t) => t.type === 'elapsed')) return 'duration';
	const dateTokens = tokens.filter((t): t is Extract<Token, { type: 'date' }> => t.type === 'date');
	const minuteFlags = monthOrMinute(tokens);
	let date = false;
	let time = tokens.some((t) => t.type === 'ampm');
	for (const t of dateTokens) {
		const letter = t.text.charAt(0).toLowerCase();
		if (letter === 'h' || letter === 's' || (letter === 'm' && minuteFlags.get(t))) time = true;
		else date = true;
	}
	return date && time ? 'datetime' : time ? 'time' : 'date';
}

/** For every `m` token: true when it means minutes (next to hours or seconds), false for months. */
function monthOrMinute(tokens: Token[]): Map<Token, boolean> {
	const flags = new Map<Token, boolean>();
	const timeTokens = tokens.filter((t) => t.type === 'date' || t.type === 'elapsed');
	timeTokens.forEach((t, n) => {
		if (t.type !== 'date' || t.text.charAt(0).toLowerCase() !== 'm' || t.text.length > 2) return;
		const prev = timeTokens[n - 1];
		const next = timeTokens[n + 1];
		const isHour = (x?: Token) =>
			(x?.type === 'date' && /^h/i.test(x.text)) || (x?.type === 'elapsed' && x.unit === 'h');
		const isSecond = (x?: Token) =>
			(x?.type === 'date' && /^s/i.test(x.text)) || (x?.type === 'elapsed' && x.unit === 's');
		flags.set(t, isHour(prev) || isSecond(next));
	});
	return flags;
}

// ---------------------------------------------------------------------------------------------
// Dates

export interface DateParts {
	year: number;
	month: number; // 1–12
	day: number; // 0 for Excel's "day zero"
	hours: number;
	minutes: number;
	seconds: number;
	milliseconds: number;
	/** 0 = Sunday. */
	weekday: number;
}

const MS_PER_DAY = 86_400_000;
const EPOCH_1900 = Date.UTC(1899, 11, 30);
const EPOCH_1904 = Date.UTC(1904, 0, 1);
/** 9999-12-31, the last day Excel can show. */
export const MAX_SERIAL = 2_958_465;

/**
 * Calendar parts of an Excel serial number. In the 1900 system serial 60 is 29 February 1900,
 * a day that never existed (kept for Lotus 1-2-3 compatibility), and 0 is 0 January 1900.
 * Time is rounded to the millisecond, or to `precision` digits of a second.
 */
export function serialToParts(serial: number, date1904 = false, precision = 3): DateParts | undefined {
	if (!Number.isFinite(serial) || serial < 0 || serial >= MAX_SERIAL + 1) return undefined;
	const unit = 10 ** (3 - Math.min(Math.max(precision, 0), 3));
	let days = Math.floor(serial);
	let ms = Math.round(((serial - days) * MS_PER_DAY) / unit) * unit;
	if (ms >= MS_PER_DAY) {
		days += 1;
		ms -= MS_PER_DAY;
	}
	const time = {
		hours: Math.floor(ms / 3_600_000),
		minutes: Math.floor(ms / 60_000) % 60,
		seconds: Math.floor(ms / 1000) % 60,
		milliseconds: ms % 1000,
	};
	if (date1904) {
		const d = new Date(EPOCH_1904 + days * MS_PER_DAY);
		return {
			year: d.getUTCFullYear(),
			month: d.getUTCMonth() + 1,
			day: d.getUTCDate(),
			...time,
			weekday: d.getUTCDay(),
		};
	}
	const weekday = (days + 6) % 7; // Excel's own weekdays (it thinks 1 January 1900 was a Sunday)
	if (days === 0) return { year: 1900, month: 1, day: 0, ...time, weekday };
	if (days === 60) return { year: 1900, month: 2, day: 29, ...time, weekday };
	const d = new Date(EPOCH_1900 + (days < 60 ? days + 1 : days) * MS_PER_DAY);
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), ...time, weekday };
}

/** Excel serial number for a calendar date and time (UTC fields), or undefined outside Excel's range. */
export function partsToSerial(
	year: number,
	month: number,
	day: number,
	hours = 0,
	minutes = 0,
	seconds = 0,
	milliseconds = 0,
	date1904 = false,
): number | undefined {
	const ms = Date.UTC(year, month - 1, day);
	const check = new Date(ms);
	if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
		return undefined;
	let days = (ms - (date1904 ? EPOCH_1904 : EPOCH_1900)) / MS_PER_DAY;
	// Before 1 March 1900 the 1900 system counts from 31 December 1899 (no fictitious leap day yet).
	if (!date1904 && days < 61) days -= 1;
	if (days < (date1904 ? 0 : 1) || days > (date1904 ? MAX_SERIAL - 1462 : MAX_SERIAL)) return undefined;
	return days + (hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + milliseconds) / MS_PER_DAY;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** ISO 8601 text for a date serial: `2024-03-15`, `13:45:00` or `2024-03-15T13:45:00` (separator configurable). */
export function serialToIso(
	serial: number,
	kind: 'date' | 'time' | 'datetime' | 'duration',
	date1904 = false,
	separator = 'T',
): string | undefined {
	if (kind === 'duration') {
		if (!Number.isFinite(serial)) return undefined;
		const negative = serial < 0;
		const totalMs = Math.round(Math.abs(serial) * MS_PER_DAY);
		const h = Math.floor(totalMs / 3_600_000);
		const rest = totalMs % 3_600_000;
		const ms = rest % 1000;
		const text = `${pad(h)}:${pad(Math.floor(rest / 60_000))}:${pad(Math.floor(rest / 1000) % 60)}${ms ? `.${pad(ms, 3)}` : ''}`;
		return negative ? `-${text}` : text;
	}
	const p = serialToParts(serial, date1904);
	if (!p) return undefined;
	const date = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
	const time = `${pad(p.hours)}:${pad(p.minutes)}:${pad(p.seconds)}${p.milliseconds ? `.${pad(p.milliseconds, 3)}` : ''}`;
	// A time-of-day format on a value of a day or more would hide the date: keep it.
	if (kind === 'time' && serial < 1) return time;
	if (kind === 'date' && serial === Math.floor(serial)) return date;
	return `${date}${separator}${time}`;
}

// ---------------------------------------------------------------------------------------------
// Rendering

const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function renderDate(serial: number, section: Section, date1904: boolean): string | undefined {
	const tokens = section.tokens;
	const precision = Math.max(0, ...tokens.map((t) => (t.type === 'subsec' ? t.digits : 0)));
	const hasElapsed = tokens.some((t) => t.type === 'elapsed');
	if (serial < 0 && !hasElapsed) return undefined;
	const p = serialToParts(Math.abs(serial), date1904, precision);
	if (!p) return undefined;
	const twelve = tokens.some((t) => t.type === 'ampm');
	const minuteFlags = monthOrMinute(tokens);
	const unit = 10 ** -precision;
	const totalSeconds = Math.round((Math.abs(serial) * 86400) / unit) * unit;
	let out = serial < 0 ? '-' : '';
	for (const t of tokens) {
		switch (t.type) {
			case 'lit':
				out += t.text;
				break;
			case 'elapsed': {
				const value =
					t.unit === 'h'
						? Math.floor(totalSeconds / 3600)
						: t.unit === 'm'
							? Math.floor(totalSeconds / 60)
							: Math.floor(totalSeconds);
				out += pad(value, t.width);
				break;
			}
			case 'ampm': {
				const pm = p.hours >= 12;
				const [am, pmText] = t.text.split('/') as [string, string];
				out += pm ? pmText : am;
				break;
			}
			case 'subsec':
				out += `.${pad(Math.round(p.milliseconds / 10 ** (3 - t.digits)), t.digits)}`;
				break;
			case 'date': {
				const letter = t.text.charAt(0).toLowerCase();
				const n = t.text.length;
				if (letter === 'y' || letter === 'e')
					out += n <= 2 && letter === 'y' ? pad(p.year % 100) : pad(p.year, 4);
				else if (letter === 'b') out += n <= 2 ? pad((p.year + 543) % 100) : String(p.year + 543);
				else if (letter === 'g') break;
				else if (letter === 'm' && minuteFlags.get(t)) out += n === 1 ? String(p.minutes) : pad(p.minutes);
				else if (letter === 'm') {
					const name = MONTHS[p.month - 1]!;
					out +=
						n === 1
							? String(p.month)
							: n === 2
								? pad(p.month)
								: n === 3
									? name.slice(0, 3)
									: n === 5
										? name.charAt(0)
										: name;
				} else if (letter === 'd') {
					const name = DAYS[p.weekday]!;
					out += n === 1 ? String(p.day) : n === 2 ? pad(p.day) : n === 3 ? name.slice(0, 3) : name;
				} else if (letter === 'h') {
					const h = twelve ? p.hours % 12 || 12 : p.hours;
					out += n === 1 ? String(h) : pad(h);
				} else if (letter === 's') out += n === 1 ? String(p.seconds) : pad(p.seconds);
				break;
			}
			default:
				break;
		}
	}
	return out;
}

/** `value` rounded half away from zero to `places` decimals, as digit strings (Excel works to 15 digits). */
function roundDecimal(value: number, places: number): { int: string; frac: string } {
	const [mantissa = '0', exp = '0'] = Math.abs(value).toPrecision(15).split('e');
	const [whole = '0', fraction = ''] = mantissa.split('.');
	let digits = whole + fraction;
	let point = whole.length + Number(exp);
	if (point < 0) {
		digits = '0'.repeat(-point) + digits;
		point = 0;
	}
	if (point > digits.length) digits += '0'.repeat(point - digits.length);
	const keep = point + places;
	let kept = digits.slice(0, keep).padEnd(keep, '0');
	if (Number(digits.charAt(keep) || '0') >= 5) {
		const chars = kept.split('');
		let k = chars.length - 1;
		while (k >= 0) {
			if (chars[k] === '9') {
				chars[k] = '0';
				k--;
			} else {
				chars[k] = String(Number(chars[k]) + 1);
				break;
			}
		}
		kept = (k < 0 ? '1' : '') + chars.join('');
		if (k < 0) point++;
	}
	const int = kept.slice(0, kept.length - places).replace(/^0+(?=\d)/, '') || '0';
	return { int, frac: kept.slice(kept.length - places) };
}

/**
 * "General", for text rather than a cell of fixed width: up to 15 significant digits (all Excel
 * keeps), in scientific notation only for very large or small numbers.
 */
export function formatGeneral(value: number): string {
	if (!Number.isFinite(value)) return String(value);
	if (value === 0) return '0';
	const abs = Math.abs(value);
	if (abs >= 1e15 || abs < 1e-6) {
		const [m = '0', e = '0'] = value.toExponential(14).split('e');
		const mantissa = m.includes('.') ? m.replace(/\.?0+$/, '') : m;
		const exponent = Number(e);
		return `${mantissa}E${exponent < 0 ? '-' : '+'}${pad(Math.abs(exponent))}`;
	}
	return String(Number(value.toPrecision(15)));
}

function groupThousands(int: string): string {
	return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Best fraction for `value` with a denominator of at most `maxDen` (continued fractions). */
function approximate(value: number, maxDen: number): [number, number] {
	let [h0, h1, k0, k1] = [0, 1, 1, 0];
	let x = value;
	for (let n = 0; n < 64; n++) {
		const a = Math.floor(x);
		const h2 = a * h1 + h0;
		const k2 = a * k1 + k0;
		if (k2 > maxDen) break;
		[h0, h1, k0, k1] = [h1, h2, k1, k2];
		if (Math.abs(x - a) < 1e-12) break;
		x = 1 / (x - a);
	}
	return [h1, k1];
}

function renderFraction(value: number, tokens: Token[]): string {
	const slash = tokens.findIndex((t) => t.type === 'slash');
	const before = tokens.slice(0, slash);
	const after = tokens.slice(slash + 1);
	// "# ?/?": an integer part, a literal gap, then the numerator.
	let numStart = before.length;
	while (numStart > 0 && before[numStart - 1]!.type === 'digit') numStart--;
	const intTokens = before.slice(0, numStart);
	const hasInt = intTokens.some((t) => t.type === 'digit');
	const numWidth = before.length - numStart;
	const denTokens = after.filter((t) => t.type === 'digit');
	const fixed = after
		.filter((t) => t.type === 'lit')
		.map((t) => (t as { text: string }).text)
		.join('')
		.trim();
	const fixedDen = /^\d+$/.test(fixed) && denTokens.length === 0 ? Number(fixed) : undefined;
	const whole = hasInt ? Math.floor(value) : 0;
	const rest = value - whole;
	let num: number;
	let den: number;
	if (fixedDen) {
		den = fixedDen;
		num = Math.round(rest * den);
	} else {
		[num, den] = approximate(rest, 10 ** Math.max(denTokens.length, 1) - 1);
	}
	let intPart = whole;
	if (num === den && hasInt) {
		intPart += 1;
		num = 0;
	}
	const lead = intTokens
		.filter((t) => t.type === 'lit')
		.map((t) => (t as { text: string }).text)
		.join('');
	const tail = after
		.filter((t) => t.type === 'lit')
		.map((t) => (t as { text: string }).text)
		.join('');
	const intText = hasInt && (intPart > 0 || num === 0) ? String(intPart) : '';
	if (num === 0) return intText || '0';
	const fraction = `${String(num).padStart(numWidth, ' ')}/${fixedDen ? fixed : String(den)}`;
	return `${intText}${intText ? lead || ' ' : ''}${fraction}${fixedDen ? '' : tail}`.trim();
}

function renderNumber(value: number, section: Section, withMinus: boolean): string {
	const tokens = section.tokens;
	if (tokens.some((t) => t.type === 'general')) {
		return tokens
			.map((t) =>
				t.type === 'general' ? formatGeneral(withMinus ? -value : value) : t.type === 'lit' ? t.text : '',
			)
			.join('');
	}
	let v = value;
	for (const t of tokens) if (t.type === 'percent') v *= 100;
	const digitIndexes = tokens.flatMap((t, n) => (t.type === 'digit' ? [n] : []));
	if (digitIndexes.length === 0) {
		// Only text, e.g. "-" in an accounting format's zero section.
		const text = tokens.map((t) => (t.type === 'lit' ? t.text : t.type === 'percent' ? '%' : '')).join('');
		return withMinus ? `-${text}` : text;
	}
	// Commas right after the last digit before the point (or end) divide by 1000 each.
	const pointIndex = tokens.findIndex((t) => t.type === 'point');
	const expIndex = tokens.findIndex((t) => t.type === 'exp');
	const intEnd = pointIndex >= 0 ? pointIndex : expIndex >= 0 ? expIndex : tokens.length;
	const scaleCommas = new Set<number>();
	for (let n = 0; n < tokens.length; n++) {
		if (tokens[n]!.type !== 'comma') continue;
		const nextDigit = tokens.slice(n + 1).findIndex((t) => t.type === 'digit' || t.type === 'point');
		const nextIsDigit = tokens[n + 1]?.type === 'digit';
		const prevIsDigit = tokens[n - 1]?.type === 'digit' || scaleCommas.has(n - 1);
		if (prevIsDigit && !nextIsDigit && (nextDigit < 0 || tokens[n + 1 + nextDigit]!.type === 'point'))
			scaleCommas.add(n);
	}
	for (let n = 0; n < scaleCommas.size; n++) v /= 1000;
	const grouping = tokens.some(
		(t, n) => t.type === 'comma' && !scaleCommas.has(n) && n < intEnd && tokens[n - 1]?.type === 'digit',
	);

	if (tokens.some((t) => t.type === 'slash')) {
		const text = renderFraction(v, tokens);
		return withMinus ? `-${text}` : text;
	}

	let exponentText = '';
	if (expIndex >= 0) {
		const intCount = tokens
			.slice(0, pointIndex >= 0 ? pointIndex : expIndex)
			.filter((t) => t.type === 'digit').length;
		const fracCount =
			pointIndex >= 0 ? tokens.slice(pointIndex, expIndex).filter((t) => t.type === 'digit').length : 0;
		let exponent = v === 0 ? 0 : Math.floor(Math.log10(v));
		if (intCount > 1) exponent = Math.floor(exponent / intCount) * intCount;
		else exponent -= Math.max(intCount, 1) - 1;
		let mantissa = v / 10 ** exponent;
		const rounded = roundDecimal(mantissa, fracCount);
		if (intCount <= 1 && rounded.int.length > 1) {
			exponent += 1;
			mantissa = v / 10 ** exponent;
		}
		v = mantissa;
		const expDigits = tokens.slice(expIndex + 1).filter((t) => t.type === 'digit').length;
		const expToken = tokens[expIndex] as { plus: boolean };
		exponentText = `E${exponent < 0 ? '-' : expToken.plus ? '+' : ''}${pad(Math.abs(exponent), expDigits)}`;
	}

	const intTokens = tokens.slice(0, intEnd);
	const fracEnd = expIndex >= 0 ? expIndex : tokens.length;
	const fracTokens = pointIndex >= 0 ? tokens.slice(pointIndex + 1, fracEnd) : [];
	const fracPlaces = fracTokens.filter((t) => t.type === 'digit').length;
	const { int, frac } = roundDecimal(v, fracPlaces);
	const isZero = /^0*$/.test(int + frac);

	// Integer part: digits fill the placeholders from the right; extra digits go in the first one.
	const intPlaces = intTokens.filter((t) => t.type === 'digit') as { ch: string }[];
	let intDigits = int === '0' ? '' : int;
	const minZeros = intPlaces.length - intPlaces.findIndex((t) => t.ch === '0');
	if (intPlaces.findIndex((t) => t.ch === '0') >= 0) intDigits = intDigits.padStart(minZeros, '0');
	let intOut = '';
	if (grouping) {
		const before = intTokens.slice(
			0,
			intTokens.findIndex((t) => t.type === 'digit'),
		);
		const lastDigit = intTokens.length - 1 - [...intTokens].reverse().findIndex((t) => t.type === 'digit');
		const between = intTokens.slice(lastDigit + 1);
		const spaces = intPlaces.filter((t) => t.ch === '?').length - intDigits.length;
		const text = (list: Token[]) =>
			list.map((t) => (t.type === 'lit' ? t.text : t.type === 'percent' ? '%' : '')).join('');
		intOut = text(before) + ' '.repeat(Math.max(0, spaces)) + groupThousands(intDigits) + text(between);
	} else {
		let remaining = intDigits;
		const parts: string[] = [];
		let placeholdersLeft = intPlaces.length;
		for (let n = intTokens.length - 1; n >= 0; n--) {
			const t = intTokens[n]!;
			if (t.type === 'lit') parts.unshift(t.text);
			else if (t.type === 'percent') parts.unshift('%');
			else if (t.type === 'digit') {
				placeholdersLeft--;
				if (placeholdersLeft === 0) {
					parts.unshift(remaining || (t.ch === '?' ? ' ' : ''));
					remaining = '';
				} else if (remaining) {
					parts.unshift(remaining.slice(-1));
					remaining = remaining.slice(0, -1);
				} else parts.unshift(t.ch === '?' ? ' ' : '');
			}
		}
		intOut = parts.join('');
	}

	// Fraction part: digits fill from the left; trailing zeros vanish for # and become spaces for ?.
	let fracOut = '';
	if (pointIndex >= 0) {
		const chars = frac.split('');
		const places = fracTokens.filter((t) => t.type === 'digit') as { ch: string }[];
		for (let n = places.length - 1; n >= 0 && chars[n] === '0'; n--) {
			if (places[n]!.ch === '0') break;
			chars[n] = places[n]!.ch === '?' ? ' ' : '';
		}
		let d = 0;
		fracOut = '.';
		for (const t of fracTokens) {
			if (t.type === 'digit') fracOut += chars[d++] ?? '';
			else if (t.type === 'lit') fracOut += t.text;
			else if (t.type === 'percent') fracOut += '%';
		}
	}
	const exponentTail =
		expIndex < 0
			? ''
			: exponentText +
				tokens
					.slice(expIndex + 1)
					.map((t) => (t.type === 'lit' ? t.text : t.type === 'percent' ? '%' : ''))
					.join('');
	const text = intOut + fracOut + exponentTail;
	return withMinus && !isZero ? `-${text}` : text;
}

function matches(condition: NonNullable<Section['condition']>, value: number): boolean {
	const { op, value: x } = condition;
	return op === '<'
		? value < x
		: op === '<='
			? value <= x
			: op === '>'
				? value > x
				: op === '>='
					? value >= x
					: op === '='
						? value === x
						: value !== x;
}

/**
 * Display text for a number in a format, as Excel shows it in a cell (without column-width
 * effects: no "####" and no fill characters). Unknown or impossible dates fall back to General.
 */
export function formatNumber(value: number, code: string, date1904 = false): string {
	const all = sections(code || 'General');
	const numeric = all.filter((s, n) => n < 3 || s.tokens.every((t) => t.type !== 'text'));
	let section: Section | undefined;
	let withMinus = false;
	if (numeric.some((s) => s.condition)) {
		section = numeric.find((s) => s.condition && matches(s.condition, value));
		section ??= numeric.find((s) => !s.condition);
		withMinus = value < 0 && section === numeric[0] && !section?.condition;
	} else if (numeric.length === 1 || (numeric.length === 2 && value >= 0) || value > 0) {
		section = numeric[0];
		withMinus = value < 0;
	} else if (value < 0) section = numeric[1];
	else section = numeric[2] ?? numeric[0];
	if (!section) return formatGeneral(value);
	if (section.isDate) return renderDate(value, section, date1904) ?? formatGeneral(value);
	// A text format ("@") shows numbers as General.
	if (section.tokens.some((t) => t.type === 'text')) return formatGeneral(value);
	return renderNumber(Math.abs(value), section, withMinus);
}

/** Text in a format's text section (the fourth, or one with `@`), e.g. `;;;@" units"`. */
export function formatText(text: string, code: string): string {
	const all = sections(code || 'General');
	const section = all[3] ?? all.find((s) => s.tokens.some((t) => t.type === 'text'));
	if (!section) return text;
	return section.tokens.map((t) => (t.type === 'text' ? text : t.type === 'lit' ? t.text : '')).join('');
}
