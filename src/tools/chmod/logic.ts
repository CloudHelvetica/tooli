/** Unix permission bits: parsing octal, symbolic (rwxr-xr-x) and chmod-style (u+x,go-w) notation. */

export const WHO = ['user', 'group', 'other'] as const;
export const WHAT = ['read', 'write', 'execute'] as const;
export type Who = (typeof WHO)[number];
export type What = (typeof WHAT)[number];

/** Permission bits as a number from 0 to 0o7777. */
export type Mode = number;

const BIT: Record<Who, Record<What, number>> = {
	user: { read: 0o400, write: 0o200, execute: 0o100 },
	group: { read: 0o040, write: 0o020, execute: 0o010 },
	other: { read: 0o004, write: 0o002, execute: 0o001 },
};
export const SETUID = 0o4000;
export const SETGID = 0o2000;
export const STICKY = 0o1000;

export function bit(who: Who, what: What): number {
	return BIT[who][what];
}

/** "755", "0644", "4755" → mode. */
export function parseOctal(text: string): Mode {
	const t = text.trim().replace(/^0o/i, '');
	if (!/^[0-7]{1,4}$/.test(t))
		throw new Error('Octal permissions are 3 or 4 digits from 0 to 7, like 755 or 4755.');
	return parseInt(t, 8);
}

/** "rwxr-xr-x" (optionally with a leading file type such as "-" or "d", as ls -l shows) → mode. */
export function parseSymbolic(text: string): Mode {
	let t = text.trim();
	if (t.length === 10) t = t.slice(1);
	if (!/^[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]$/.test(t))
		throw new Error('Symbolic permissions are 9 characters like rwxr-xr-x.');
	let mode = 0;
	WHO.forEach((who, i) => {
		const part = t.slice(i * 3, i * 3 + 3);
		if (part[0] === 'r') mode |= BIT[who].read;
		if (part[1] === 'w') mode |= BIT[who].write;
		const x = part[2];
		if (x === 'x' || x === 's' || x === 't') mode |= BIT[who].execute;
		if (x === 's' || x === 'S') mode |= who === 'user' ? SETUID : SETGID;
		if (x === 't' || x === 'T') mode |= STICKY;
	});
	return mode;
}

/** Apply chmod's symbolic syntax ("u+x", "go-w", "a=r,u+w", "+x") to a starting mode. */
export function applyChmod(start: Mode, expr: string): Mode {
	let mode = start;
	const clauses = expr.trim().split(',');
	for (const clause of clauses) {
		const m = /^([ugoa]*)([+\-=][rwxXst]*)+$/.exec(clause.trim());
		if (!m) throw new Error(`"${clause.trim()}" isn't chmod syntax. Try something like u+x, go-w or a=r.`);
		const whoPart = m[1] || 'a';
		const who: Who[] = whoPart.includes('a')
			? [...WHO]
			: [...new Set([...whoPart].map((c) => ({ u: 'user', g: 'group', o: 'other' })[c] as Who))];
		const ops =
			clause
				.trim()
				.slice(m[1].length)
				.match(/[+\-=][rwxXst]*/g) ?? [];
		for (const op of ops) {
			const sign = op[0];
			let bits = 0;
			for (const c of op.slice(1)) {
				for (const w of who) {
					if (c === 'r') bits |= BIT[w].read;
					if (c === 'w') bits |= BIT[w].write;
					if (c === 'x') bits |= BIT[w].execute;
					// X: execute only if some execute bit is already set (as for a directory).
					if (c === 'X' && mode & 0o111) bits |= BIT[w].execute;
					if (c === 's' && w === 'user') bits |= SETUID;
					if (c === 's' && w === 'group') bits |= SETGID;
				}
				if (c === 't') bits |= STICKY;
			}
			if (sign === '+') mode |= bits;
			else if (sign === '-') mode &= ~bits;
			else {
				let clear = 0;
				for (const w of who) clear |= BIT[w].read | BIT[w].write | BIT[w].execute;
				if (who.includes('user')) clear |= SETUID;
				if (who.includes('group')) clear |= SETGID;
				mode = (mode & ~clear) | bits;
			}
		}
	}
	return mode;
}

/** Guess what was typed: octal, symbolic, or a chmod expression applied to `current`. */
export function parseAny(text: string, current: Mode): Mode {
	const t = text.trim();
	if (!t) throw new Error('Type permissions like 755, rwxr-xr-x or u+x.');
	if (/^(0o)?[0-7]{1,4}$/i.test(t)) return parseOctal(t);
	if (SYMBOLIC.test(t)) return parseSymbolic(t);
	return applyChmod(current, t);
}

const SYMBOLIC = /^[-dlbcps]?[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]$/;

/** Whether the text changes a mode (u+x) rather than stating one (755, rwxr-xr-x). */
export function isRelative(text: string): boolean {
	const t = text.trim();
	return !/^(0o)?[0-7]{1,4}$/i.test(t) && !SYMBOLIC.test(t);
}

export function toOctal(mode: Mode): string {
	const s = (mode & 0o7777).toString(8).padStart(3, '0');
	return mode & 0o7000 ? s.padStart(4, '0') : s;
}

export function toSymbolic(mode: Mode): string {
	let out = '';
	for (const who of WHO) {
		out += mode & BIT[who].read ? 'r' : '-';
		out += mode & BIT[who].write ? 'w' : '-';
		const x = mode & BIT[who].execute;
		const special = who === 'user' ? mode & SETUID : who === 'group' ? mode & SETGID : mode & STICKY;
		const letter = who === 'other' ? 't' : 's';
		out += special ? (x ? letter : letter.toUpperCase()) : x ? 'x' : '-';
	}
	return out;
}

/** The shortest u=…,g=…,o=… form chmod accepts, e.g. "u=rwx,g=rx,o=rx". */
export function toChmodSymbolic(mode: Mode): string {
	return WHO.map((who) => {
		let p = '';
		if (mode & BIT[who].read) p += 'r';
		if (mode & BIT[who].write) p += 'w';
		if (mode & BIT[who].execute) p += 'x';
		if (who === 'user' && mode & SETUID) p += 's';
		if (who === 'group' && mode & SETGID) p += 's';
		if (who === 'other' && mode & STICKY) p += 't';
		return `${who[0]}=${p}`;
	}).join(',');
}

/** Plain-English summary of who may do what. */
export function describeMode(mode: Mode): string[] {
	const names: Record<Who, string> = { user: 'The owner', group: 'The group', other: 'Everyone else' };
	const lines = WHO.map((who) => {
		const can = WHAT.filter((w) => mode & BIT[who][w]);
		const verbs = can.map((w) => ({ read: 'read', write: 'change', execute: 'run' })[w]);
		return `${names[who]} can ${verbs.length ? joinWords(verbs) : 'do nothing'}.`;
	});
	if (mode & SETUID) lines.push('Setuid: the program runs as its owner, whoever starts it.');
	if (mode & SETGID)
		lines.push("Setgid: the program runs with the file's group (on a folder, new files inherit its group).");
	if (mode & STICKY)
		lines.push("Sticky bit: in this folder, only a file's owner can delete or rename it (as in /tmp).");
	if (mode & 0o002) lines.push('Warning: anyone on the system can change this file.');
	return lines;
}

function joinWords(words: string[]): string {
	return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

export const PRESETS: { mode: string; label: string }[] = [
	{ mode: '644', label: '644 · files' },
	{ mode: '755', label: '755 · programs & folders' },
	{ mode: '600', label: '600 · private (SSH keys)' },
	{ mode: '700', label: '700 · private folder' },
	{ mode: '664', label: '664 · shared with group' },
	{ mode: '775', label: '775 · group folder' },
	{ mode: '1777', label: '1777 · like /tmp' },
	{ mode: '400', label: '400 · read-only' },
];
