/**
 * Reads log lines: when they happened, how serious they are, and which are the same message with
 * different details. Also buckets for the timeline and the spikes in it. Pure functions, no DOM.
 */

// ----- Levels -----

/** From least to most serious. The position is stored for every entry. */
export const LEVELS = ['other', 'debug', 'info', 'warning', 'error'] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL = { other: 0, debug: 1, info: 2, warning: 3, error: 4 } as const satisfies Record<
	Level,
	number
>;

const WORDS: Record<string, number> = {
	emerg: LEVEL.error,
	emergency: LEVEL.error,
	panic: LEVEL.error,
	alert: LEVEL.error,
	fatal: LEVEL.error,
	critical: LEVEL.error,
	crit: LEVEL.error,
	severe: LEVEL.error,
	error: LEVEL.error,
	err: LEVEL.error,
	warning: LEVEL.warning,
	warn: LEVEL.warning,
	notice: LEVEL.info,
	information: LEVEL.info,
	info: LEVEL.info,
	debug: LEVEL.debug,
	dbug: LEVEL.debug,
	trace: LEVEL.debug,
	verbose: LEVEL.debug,
	fine: LEVEL.debug,
};
const WORD_LIST = Object.keys(WORDS)
	.sort((a, b) => b.length - a.length)
	.join('|');

const KEYED = new RegExp(
	`(?:^|[\\s,{])"?(?:log\\.)?(?:level|severity|lvl|levelname|loglevel|@l)"?\\s*[:=]\\s*"?(${WORD_LIST}|\\d{2})\\b`,
	'i',
);
/** ERROR as a word in capitals; or any case when set apart: [error], <warn>, "error:", |info|. */
const CAPITALS = new RegExp(`\\b(${WORD_LIST.toUpperCase()})\\b`);
const SET_APART = new RegExp(`[[<(|](?:[\\w.-]+:)?(${WORD_LIST})[\\]>)|]|(?:^|\\s)(${WORD_LIST}):`, 'i');
const KLOG = /^([IWEF])\d{4} \d\d:\d\d:\d\d\./;
const HTTP_STATUS = /" ([1-5]\d\d) (?:\d+|-)(?:\s|$)/;
const EXCEPTION =
	/^(?:Traceback \(|(?:Uncaught |Unhandled |Caused by: )?[\w.$]*(?:Exception|Error)\b(?::|$))/;

/** How far into a line to look for a level: past that, it is part of the message. */
const HEAD = 240;

export function lineLevel(line: string): number {
	const head = line.length > HEAD ? line.slice(0, HEAD) : line;
	const keyed = KEYED.exec(head.startsWith('{') ? line.slice(0, 4000) : head);
	if (keyed) {
		const word = keyed[1]!.toLowerCase();
		const known = WORDS[word];
		if (known !== undefined) return known;
		// pino and bunyan: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal.
		const n = Number(word);
		return n >= 50 ? LEVEL.error : n >= 40 ? LEVEL.warning : n >= 30 ? LEVEL.info : LEVEL.debug;
	}
	const klog = KLOG.exec(head);
	if (klog) return { I: LEVEL.info, W: LEVEL.warning, E: LEVEL.error, F: LEVEL.error }[klog[1]!]!;
	const status = HTTP_STATUS.exec(line);
	if (status) {
		const code = Number(status[1]);
		return code >= 500 ? LEVEL.error : code >= 400 ? LEVEL.warning : LEVEL.info;
	}
	const word = CAPITALS.exec(head)?.[1] ?? '';
	const apart = SET_APART.exec(head);
	const found = word || apart?.[1] || apart?.[2];
	if (found) return WORDS[found.toLowerCase()]!;
	return EXCEPTION.test(head) ? LEVEL.error : LEVEL.other;
}

// ----- Times -----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const CLOCK = '(\\d\\d):(\\d\\d):(\\d\\d)(?:[.,](\\d{1,9}))?';
const ZONE = '\\s?(Z|[+-]\\d\\d:?\\d\\d)?';

const PATTERNS = {
	/** 2026-12-21T22:11:10.123Z, 2026/12/21 22:11:10 */
	iso: new RegExp(`(\\d{4})[-/](\\d\\d)[-/](\\d\\d)[T ]${CLOCK}${ZONE}`),
	/** 21/Dec/2026:22:11:10 +0000, 21-Dec-2026 22:11:10.123 */
	dayMonth: new RegExp(`(\\d{1,2})[/ -]${MONTH}[/ -](\\d{4})[: ]${CLOCK}${ZONE}`),
	/** Dec 21 22:11:10: no year */
	syslog: new RegExp(`^(?:<\\d+>)?\\[?(?:[A-Z][a-z]{2} )?${MONTH}\\s+(\\d{1,2}) ${CLOCK}(?: (\\d{4}))?`),
	/** E1221 22:11:10.123456: no year */
	klog: /^[IWEF](\d\d)(\d\d) (\d\d):(\d\d):(\d\d)\.(\d+)/,
	/** 1766355070, 1766355070.123, 1766355070123, first on the line or in a JSON field */
	epoch: /(?:^\[?|"(?:ts|time|timestamp|@timestamp|t)"\s*:\s*"?)(\d{10})(\d{3})?(?:\.(\d{1,9}))?(?=\D|$)/,
} as const;
export type TimeFormat = keyof typeof PATTERNS;
const FORMATS = Object.keys(PATTERNS) as TimeFormat[];

const EARLIEST = Date.UTC(1995, 0);
const LATEST = Date.UTC(2100, 0);
const DAY = 86_400_000;

const millis = (fraction: string | undefined) => (fraction ? Number(`0.${fraction}`) * 1000 : 0);

function zoneOffset(zone: string | undefined): number {
	if (!zone || zone === 'Z') return 0;
	const digits = zone.replace(/\D/g, '');
	const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
	return (zone.startsWith('-') ? -minutes : minutes) * 60_000;
}

/**
 * When a line happened, in milliseconds, or NaN. Times with a zone become UTC; those without are
 * kept as written (as if they were UTC). `modified` is when the file was last changed, to guess the
 * year of formats that leave it out.
 */
export function lineTime(line: string, format: TimeFormat, modified: number): number {
	const match = PATTERNS[format].exec(line.length > 400 && !line.startsWith('{') ? line.slice(0, 400) : line);
	if (!match) return NaN;
	const n = (i: number) => Number(match[i]);
	let time: number;
	if (format === 'epoch') {
		time = n(1) * 1000 + (match[2] ? n(2) : 0) + millis(match[3]);
	} else if (format === 'iso') {
		time = Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6)) + millis(match[7]) - zoneOffset(match[8]);
	} else if (format === 'dayMonth') {
		const month = MONTHS.indexOf(match[2]!.toLowerCase());
		time = Date.UTC(n(3), month, n(1), n(4), n(5), n(6)) + millis(match[7]) - zoneOffset(match[8]);
	} else {
		const syslog = format === 'syslog';
		const month = syslog ? MONTHS.indexOf(match[1]!.toLowerCase()) : n(1) - 1;
		const year = syslog && match[7] ? n(7) : new Date(modified).getUTCFullYear();
		const at = (y: number) => Date.UTC(y, month, n(2), n(3), n(4), n(5)) + millis(match[6]);
		time = at(year);
		// A December line in a file last changed in January is from the year before.
		if (!(syslog && match[7]) && time > modified + 2 * DAY) time = at(year - 1);
	}
	time = Math.round(time);
	return time >= EARLIEST && time < LATEST ? time : NaN;
}

/** The time format most of these lines use, or null if hardly any has one. */
export function detectTimeFormat(lines: string[], modified: number): TimeFormat | null {
	let best: TimeFormat | null = null;
	let most = 0;
	for (const format of FORMATS) {
		const hits = lines.filter((line) => !Number.isNaN(lineTime(line, format, modified))).length;
		if (hits > most) [best, most] = [format, hits];
	}
	return most >= Math.max(1, lines.length * 0.02) ? best : null;
}

/** Lines that belong to the entry above whatever the format: stack traces and wrapped text. */
export function isContinuation(line: string): boolean {
	return /^(?:\s+\S|Caused by: |\s*\.\.\. \d+ more|Traceback \()/.test(line) || line.trim() === '';
}

// ----- Grouping -----

const JSON_MESSAGE = /"(?:msg|message|@m|error)"\s*:\s*"((?:\\.|[^"\\])*)"/;
const LOGFMT_MESSAGE = /\b(?:msg|message)=(?:"((?:\\.|[^"\\])*)"|(\S+))/;

/** Details that differ between repeats of one message, most specific first. */
const DETAILS: [RegExp, string][] = [
	[/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>'],
	[/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '<email>'],
	[/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<ip>'],
	[/\b0x[0-9a-f]+\b/gi, '<hex>'],
	[/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, '<hex>'],
	[/"(?:\\.|[^"\\]){1,200}"/g, '"…"'],
	[/'[^'\s][^']{0,200}'(?!\w)/g, "'…'"],
	[/(\?)[^\s"')]+/g, '$1…'],
	[/(?<![A-Za-z])\d+(?:[.,:]\d+)*/g, '<n>'],
];

const TEMPLATE_LENGTH = 300;

/** A line with its time, level and variable details taken out, so repeats of a message are equal. */
export function template(line: string, format: TimeFormat | null): string {
	let text = line;
	if (/^\s*\{/.test(line)) {
		const message = JSON_MESSAGE.exec(line)?.[1];
		if (message) text = message.replace(/\\"/g, '"').replace(/\\[nrt]/g, ' ');
	} else {
		const message = LOGFMT_MESSAGE.exec(line);
		if (message) text = message[1] ?? message[2]!;
		else {
			if (format) text = text.replace(PATTERNS[format], ' ');
			// An access log's request and status say what happened; the rest is who and when.
			const request = /"([A-Z]+) ([^\s?"]+)[^"]*" ([1-5]\d\d)\b/.exec(text);
			if (request) text = `${request[1]} ${request[2]} → HTTP\u00a0${request[3]}`;
			else text = text.replace(CAPITALS, ' ').replace(SET_APART, ' ');
		}
	}
	text = text.slice(0, TEMPLATE_LENGTH * 2);
	for (const [pattern, name] of DETAILS) {
		// The status code in "HTTP 500" is the point of the message, not a detail.
		text = text.replace(pattern, (whole: string, ...args: unknown[]) => {
			const at = args.find((arg) => typeof arg === 'number') as number;
			if (name === '<n>' && text.slice(0, at).endsWith('HTTP\u00a0')) return whole;
			return name.replace('$1', typeof args[0] === 'string' ? args[0] : '');
		});
	}
	const clean = text
		.replace(/\[\s*\]|\(\s*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/^[\s\-–|:,.\]]+/, '')
		.trim();
	return (clean || line.trim()).slice(0, TEMPLATE_LENGTH);
}

/** The exception a stack trace line names, e.g. "java.io.IOException". */
export function exceptionName(line: string): string | null {
	return /^\s*(?:Caused by: )?((?:[\w$]+\.)*[\w$]*(?:Exception|Error))(?::|\s*$)/.exec(line)?.[1] ?? null;
}

// ----- Timeline -----

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const STEPS = [
	1,
	10,
	100,
	SECOND,
	2 * SECOND,
	5 * SECOND,
	10 * SECOND,
	15 * SECOND,
	30 * SECOND,
	MINUTE,
	2 * MINUTE,
	5 * MINUTE,
	10 * MINUTE,
	15 * MINUTE,
	30 * MINUTE,
	HOUR,
	2 * HOUR,
	3 * HOUR,
	6 * HOUR,
	12 * HOUR,
	DAY,
	2 * DAY,
	7 * DAY,
	30 * DAY,
	90 * DAY,
	365 * DAY,
];
export const MAX_BUCKETS = 90;

/** Round bucket limits covering `from`–`to`: at most MAX_BUCKETS of them. */
export function bucketScale(from: number, to: number): { start: number; step: number; count: number } {
	const step =
		STEPS.find((s) => Math.floor(to / s) - Math.floor(from / s) + 1 <= MAX_BUCKETS) ??
		Math.ceil((to - from + 1) / (MAX_BUCKETS - 1));
	const start = Math.floor(from / step) * step;
	return { start, step, count: Math.floor((to - start) / step) + 1 };
}

export interface Spike {
	/** First and last bucket. */
	first: number;
	last: number;
	/** Entries in the busiest bucket, and in a usual one. */
	peak: number;
	usual: number;
}

const median = (sorted: number[]) => {
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Buckets that stand well above the rest: over the median by more than 5 median deviations, and at
 * least 3 times as many. Neighbouring ones are one spike. The biggest come first.
 */
export function findSpikes(counts: number[], limit = 3): Spike[] {
	if (counts.length < 6) return [];
	const usual = median(counts.toSorted((a, b) => a - b));
	const spread = median(counts.map((c) => Math.abs(c - usual)).sort((a, b) => a - b));
	const threshold = Math.max(5, usual * 3, usual + 5 * 1.4826 * spread);
	const spikes: Spike[] = [];
	counts.forEach((count, i) => {
		if (count < threshold) return;
		const previous = spikes.at(-1);
		if (previous?.last === i - 1) {
			previous.last = i;
			previous.peak = Math.max(previous.peak, count);
		} else spikes.push({ first: i, last: i, peak: count, usual });
	});
	return spikes.sort((a, b) => b.peak - a.peak).slice(0, limit);
}

// ----- Filtering -----

export interface TextFilter {
	text: string;
	regex: boolean;
	matchCase: boolean;
	/** Keep the entries that don't match. */
	exclude: boolean;
}

/** A test for one entry's text, or null when there is nothing to filter by. */
export function textMatcher(filter: TextFilter): ((text: string) => boolean) | null {
	if (!filter.text) return null;
	const source = filter.regex ? filter.text : filter.text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
	let pattern: RegExp;
	try {
		pattern = new RegExp(source, `m${filter.matchCase ? '' : 'i'}`);
	} catch (err) {
		throw new Error(`Invalid pattern: ${(err as Error).message.replace(/^.*: /, '')}`);
	}
	return filter.exclude ? (text) => !pattern.test(text) : (text) => pattern.test(text);
}
