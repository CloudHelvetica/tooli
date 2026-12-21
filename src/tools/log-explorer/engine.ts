/**
 * An index of a log file: where every entry starts, when it happened, its level and its group. The
 * text itself stays in the file and is read again when needed, so files much larger than memory
 * would allow as strings can be searched. Runs in a worker, and in Node for the tests.
 */
import {
	bucketScale,
	detectTimeFormat,
	exceptionName,
	findSpikes,
	isContinuation,
	LEVEL,
	LEVELS,
	lineLevel,
	lineTime,
	template,
	textMatcher,
	type Spike,
	type TextFilter,
	type TimeFormat,
} from './logic';

const CHUNK = 4 * 1024 * 1024;
/** A "line" longer than this is cut into pieces, so binary files can't exhaust memory. */
const MAX_LINE = 1024 * 1024;
const MAX_GROUPS = 50_000;
const SHOWN_GROUPS = 100;
/** Bars in a group's small timeline. */
const SPARK = 24;
const SAMPLE_LINES = 500;

export interface Query extends TextFilter {
	/** By position in LEVELS. */
	levels: boolean[];
	from?: number;
	to?: number;
	group?: number;
}

export interface Bucket {
	start: number;
	error: number;
	warning: number;
	other: number;
}

export interface Group {
	id: number;
	level: number;
	text: string;
	count: number;
	first: number;
	last: number;
	spark: number[];
}

export interface Summary {
	size: number;
	lines: number;
	entries: number;
	format: TimeFormat | null;
	/** Entries by level, in the order of LEVELS. */
	levels: number[];
	from: number;
	to: number;
}

export interface QueryResult {
	matches: number;
	levels: number[];
	buckets: Bucket[];
	step: number;
	spikes: Spike[];
	/** What the spikes count: errors, unless the log has none. */
	spikesIn: 'errors' | 'entries';
	groups: Group[];
	groupCount: number;
}

export interface Row {
	index: number;
	line: number;
	time: number;
	level: number;
	text: string;
	/** Lines after the first. */
	more: number;
}

/** A typed array that grows as items are added. */
class Column<T extends Float64Array | Uint32Array | Int32Array | Uint8Array> {
	length = 0;
	constructor(private data: T) {}
	push(value: number): void {
		if (this.length === this.data.length) {
			const Type = this.data.constructor as new (length: number) => T;
			const bigger = new Type(this.data.length * 2);
			bigger.set(this.data);
			this.data = bigger;
		}
		this.data[this.length++] = value;
	}
	get(index: number): number {
		return this.data[index]!;
	}
	set(index: number, value: number): void {
		this.data[index] = value;
	}
}

/** Files the browser reads as they are, or after unpacking gzip and converting UTF-16. */
export async function openLog(file: Blob): Promise<Blob> {
	const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
	if (head[0] === 0x1f && head[1] === 0x8b) {
		let unpacked: Blob;
		try {
			unpacked = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
		} catch {
			throw new Error('This gzip file is damaged or cut short.');
		}
		return openLog(unpacked);
	}
	const utf16 =
		head[0] === 0xff && head[1] === 0xfe
			? 'utf-16le'
			: head[0] === 0xfe && head[1] === 0xff
				? 'utf-16be'
				: null;
	if (!utf16) return file;
	const parts: Uint8Array<ArrayBuffer>[] = [];
	const decoder = new TextDecoder(utf16);
	const encoder = new TextEncoder();
	for (let at = 0; at < file.size; at += CHUNK) {
		const text = decoder.decode(await file.slice(at, at + CHUNK).arrayBuffer(), { stream: true });
		parts.push(encoder.encode(text));
	}
	return new Blob(parts);
}

/** One byte per character, so positions in the text are positions in the file. */
const bytewise = new TextDecoder('latin1');
const utf8 = new TextDecoder();
const NON_ASCII = /[^\0-\x7f]/;

export class LogIndex {
	private readonly starts = new Column(new Float64Array(1024));
	private readonly lineNumbers = new Column(new Uint32Array(1024));
	private readonly times = new Column(new Float64Array(1024));
	private readonly levels = new Column(new Uint8Array(1024));
	private readonly groups = new Column(new Int32Array(1024));
	private readonly templates: string[] = [];
	private readonly groupIds = new Map<string, number>();
	private format: TimeFormat | null = null;
	/** Whether nearly every entry has a time, so a line without one continues the entry above. */
	private strict = false;
	private lines = 0;
	/** The entry being read: its first line and the exception its stack trace names. */
	private pending: { text: string; exception: string | null } | null = null;
	/** Positions of the entries the last query found. */
	private found = new Uint32Array(0);

	private constructor(
		private readonly file: Blob,
		private readonly modified: number,
	) {}

	static async build(
		file: Blob,
		modified: number,
		onProgress?: (share: number) => void,
	): Promise<{ index: LogIndex; summary: Summary }> {
		const index = new LogIndex(file, modified);
		await index.detect();
		await index.read(onProgress);
		return { index, summary: index.summary() };
	}

	private async detect(): Promise<void> {
		const head = bytewise.decode(await this.file.slice(0, 256 * 1024).arrayBuffer());
		const lines = head
			.split('\n')
			.slice(0, SAMPLE_LINES)
			.filter((line) => line.trim());
		this.format = detectTimeFormat(lines, this.modified);
		if (!this.format) return;
		const format = this.format;
		const starts = lines.filter((line) => !isContinuation(line));
		const timed = starts.filter((line) => !Number.isNaN(lineTime(line, format, this.modified)));
		this.strict = timed.length >= starts.length * 0.5;
	}

	private async read(onProgress?: (share: number) => void): Promise<void> {
		let rest = new Uint8Array(0);
		let base = 0; // where `rest` starts in the file
		for (let at = 0; at < this.file.size; at += CHUNK) {
			const chunk = new Uint8Array(await this.file.slice(at, at + CHUNK).arrayBuffer());
			const bytes = new Uint8Array(rest.length + chunk.length);
			bytes.set(rest);
			bytes.set(chunk, rest.length);
			const text = bytewise.decode(bytes);
			let from = 0;
			for (;;) {
				const newline = text.indexOf('\n', from);
				if (newline === -1) break;
				this.addLine(text, bytes, from, newline, base);
				from = newline + 1;
			}
			while (text.length - from > MAX_LINE) {
				this.addLine(text, bytes, from, from + MAX_LINE, base);
				from += MAX_LINE;
			}
			rest = bytes.slice(from);
			base += from;
			onProgress?.(Math.min(1, (at + CHUNK) / this.file.size));
		}
		if (rest.length) this.addLine(bytewise.decode(rest), rest, 0, rest.length, base);
		this.finishEntry();
	}

	private addLine(text: string, bytes: Uint8Array, from: number, to: number, base: number): void {
		this.lines++;
		let line = text.slice(from, to);
		if (NON_ASCII.test(line)) line = utf8.decode(bytes.subarray(from, to));
		if (line.endsWith('\r')) line = line.slice(0, -1);
		const time = this.format ? lineTime(line, this.format, this.modified) : NaN;
		if (this.pending && Number.isNaN(time) && (this.strict || isContinuation(line))) {
			this.pending.exception ??= exceptionName(line);
			return;
		}
		if (!this.pending && line.trim() === '') return;
		this.finishEntry();
		this.starts.push(base + from);
		this.lineNumbers.push(this.lines);
		this.times.push(time);
		this.levels.push(lineLevel(line));
		this.groups.push(-1);
		this.pending = { text: line, exception: null };
	}

	/** Once all its lines are read, put an error or warning in the group of its message. */
	private finishEntry(): void {
		if (!this.pending) return;
		const { text, exception } = this.pending;
		this.pending = null;
		const last = this.levels.length - 1;
		// A stack trace makes an entry an error unless it says otherwise.
		if (exception && this.levels.get(last) === LEVEL.other) this.levels.set(last, LEVEL.error);
		const level = this.levels.get(last);
		if (level < LEVEL.warning) return;
		let key = template(text, this.format);
		if (exception && !key.includes(exception)) key += ` (${exception})`;
		let id = this.groupIds.get(key);
		if (id === undefined) {
			if (this.templates.length >= MAX_GROUPS) return;
			id = this.templates.push(key) - 1;
			this.groupIds.set(key, id);
		}
		this.groups.set(last, id);
	}

	private summary(): Summary {
		const levels = LEVELS.map(() => 0);
		let from = Infinity;
		let to = -Infinity;
		for (let i = 0; i < this.starts.length; i++) {
			levels[this.levels.get(i)]!++;
			const time = this.times.get(i);
			if (time < from) from = time;
			if (time > to) to = time;
		}
		return {
			size: this.file.size,
			lines: this.lines,
			entries: this.starts.length,
			format: this.format,
			levels,
			from,
			to,
		};
	}

	private end(entry: number): number {
		return entry + 1 < this.starts.length ? this.starts.get(entry + 1) : this.file.size;
	}

	/**
	 * Read these entries (in order) from the file, a few megabytes at a time. Stops early when
	 * `visit` or `keepGoing` returns false.
	 */
	private async scan(
		entries: Uint32Array,
		visit: (entry: number, bytes: Uint8Array, text: () => string) => void,
		keepGoing: (share: number) => boolean = () => true,
	): Promise<boolean> {
		let i = 0;
		while (i < entries.length) {
			const start = this.starts.get(entries[i]!);
			let last = i;
			while (last + 1 < entries.length && this.end(entries[last + 1]!) - start <= CHUNK) last++;
			const bytes = new Uint8Array(await this.file.slice(start, this.end(entries[last]!)).arrayBuffer());
			const plain = bytewise.decode(bytes);
			const ascii = !NON_ASCII.test(plain);
			for (; i <= last; i++) {
				const entry = entries[i]!;
				const from = this.starts.get(entry) - start;
				const to = this.end(entry) - start;
				visit(entry, bytes.subarray(from, to), () =>
					ascii ? plain.slice(from, to) : utf8.decode(bytes.subarray(from, to)),
				);
			}
			if (!keepGoing(i / entries.length)) return false;
		}
		return true;
	}

	/** Find the entries that pass the filters. Null if `keepGoing` stopped it. */
	async query(query: Query, keepGoing?: (share: number) => boolean): Promise<QueryResult | null> {
		const matches = textMatcher(query);
		const { levels, group, from = -Infinity, to = Infinity } = query;
		const timed = query.from !== undefined || query.to !== undefined;
		let found = new Uint32Array(this.starts.length);
		let count = 0;
		// Level counts ignore the level filter, so the buttons show what each would add.
		const byLevel = LEVELS.map(() => 0);
		for (let i = 0; i < this.starts.length; i++) {
			const time = this.times.get(i);
			if (timed && !(time >= from && time <= to)) continue;
			if (group !== undefined && this.groups.get(i) !== group) continue;
			found[count++] = i;
		}
		found = found.subarray(0, count);
		if (matches) {
			let kept = 0;
			const done = await this.scan(
				found,
				(entry, _, text) => {
					if (matches(text().trimEnd())) found[kept++] = entry;
				},
				keepGoing,
			);
			if (!done) return null;
			found = found.subarray(0, kept);
		}
		let kept = 0;
		for (const entry of found) {
			const level = this.levels.get(entry);
			byLevel[level]!++;
			if (levels[level]) found[kept++] = entry;
		}
		this.found = found.slice(0, kept);
		return { matches: kept, levels: byLevel, ...this.timeline(query), ...this.topGroups() };
	}

	private timeline(query: Query): Pick<QueryResult, 'buckets' | 'step' | 'spikes' | 'spikesIn'> {
		let from = Infinity;
		let to = -Infinity;
		for (const entry of this.found) {
			const time = this.times.get(entry);
			if (time < from) from = time;
			if (time > to) to = time;
		}
		// A chosen period stays on the axis whole, even where nothing happened.
		if (query.from !== undefined && query.to !== undefined) [from, to] = [query.from, query.to];
		if (!(from <= to)) return { buckets: [], step: 0, spikes: [], spikesIn: 'entries' };
		const { start, step, count } = bucketScale(from, to);
		const buckets = Array.from({ length: count }, (_, i): Bucket => ({
			start: start + i * step,
			error: 0,
			warning: 0,
			other: 0,
		}));
		let errors = 0;
		for (const entry of this.found) {
			const time = this.times.get(entry);
			if (Number.isNaN(time)) continue;
			const bucket = buckets[Math.floor((time - start) / step)];
			if (!bucket) continue;
			const level = this.levels.get(entry);
			if (level === LEVEL.error) {
				bucket.error++;
				errors++;
			} else if (level === LEVEL.warning) bucket.warning++;
			else bucket.other++;
		}
		const spikes = findSpikes(buckets.map((b) => (errors ? b.error : b.warning + b.other)));
		return { buckets, step, spikes, spikesIn: errors ? 'errors' : 'entries' };
	}

	private topGroups(): Pick<QueryResult, 'groups' | 'groupCount'> {
		const groups = new Map<number, Group>();
		let from = Infinity;
		let to = -Infinity;
		for (const entry of this.found) {
			const id = this.groups.get(entry);
			if (id < 0) continue;
			const time = this.times.get(entry);
			let group = groups.get(id);
			if (!group) {
				group = {
					id,
					level: this.levels.get(entry),
					text: this.templates[id]!,
					count: 0,
					first: time,
					last: time,
					spark: [],
				};
				groups.set(id, group);
			}
			group.count++;
			group.level = Math.max(group.level, this.levels.get(entry));
			if (time < group.first || Number.isNaN(group.first)) group.first = time;
			if (time > group.last || Number.isNaN(group.last)) group.last = time;
			if (time < from) from = time;
			if (time > to) to = time;
		}
		const top = [...groups.values()]
			.sort((a, b) => b.level - a.level || b.count - a.count)
			.slice(0, SHOWN_GROUPS);
		if (to > from) {
			const shown = new Map(top.map((group) => [group.id, group]));
			for (const group of top) group.spark = new Array<number>(SPARK).fill(0);
			for (const entry of this.found) {
				const group = shown.get(this.groups.get(entry));
				const time = this.times.get(entry);
				if (!group || Number.isNaN(time)) continue;
				group.spark[Math.min(SPARK - 1, Math.floor(((time - from) / (to - from)) * SPARK))]!++;
			}
		}
		return { groups: top, groupCount: groups.size };
	}

	/** Some of the entries the last query found, with their first line. */
	async rows(from: number, count: number, maxLength = 1000): Promise<Row[]> {
		const rows: Row[] = [];
		await this.scan(this.found.subarray(from, from + count), (entry, _, text) => {
			const lines = text().trimEnd().split(/\r?\n/);
			rows.push({
				index: entry,
				line: this.lineNumbers.get(entry),
				time: this.times.get(entry),
				level: this.levels.get(entry),
				text: lines[0]!.slice(0, maxLength),
				more: lines.length - 1,
			});
		});
		return rows;
	}

	/** The whole text of one entry, and its group. */
	async entry(index: number, maxBytes = 256 * 1024): Promise<{ text: string; cut: boolean; group: number }> {
		const start = this.starts.get(index);
		const end = this.end(index);
		const text = utf8.decode(await this.file.slice(start, Math.min(end, start + maxBytes)).arrayBuffer());
		return { text: text.trimEnd(), cut: end - start > maxBytes, group: this.groups.get(index) };
	}

	/** Everything the last query found, as a file. */
	async export(): Promise<Blob> {
		const parts: Blob[] = [];
		let batch: Uint8Array<ArrayBuffer>[] = [];
		await this.scan(
			this.found,
			(entry, bytes) => {
				batch.push(bytes as Uint8Array<ArrayBuffer>);
				// The last line of the file may not end in a line break.
				if (entry === this.starts.length - 1 && bytes.at(-1) !== 10) batch.push(new Uint8Array([10]));
			},
			() => {
				parts.push(new Blob(batch));
				batch = [];
				return true;
			},
		);
		return new Blob(parts, { type: 'text/plain' });
	}
}
