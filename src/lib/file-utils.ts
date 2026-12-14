/** Pure helpers shared by the file tools: sizes and file names. No DOM access. */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Human-readable size: 0 B, 999 B, 1.2 KB, 34 MB… (binary units). */
export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '—';
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit++;
	}
	if (unit === 0) return `${value} B`;
	const digits = value < 10 ? 1 : 0;
	return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** Signed percentage change from `before` to `after`, e.g. "−42%", "+3%", "±0%". */
export function sizeChange(before: number, after: number): string {
	if (before <= 0) return '';
	const pct = Math.round(((after - before) / before) * 100);
	if (pct === 0) return '±0%';
	return pct < 0 ? `−${-pct}%` : `+${pct}%`;
}

/** Split "photo.final.JPG" into ["photo.final", "JPG"]. Dotfiles have no extension. */
export function splitName(name: string): [base: string, ext: string] {
	const dot = name.lastIndexOf('.');
	if (dot <= 0 || dot === name.length - 1) return [name, ''];
	return [name.slice(0, dot), name.slice(dot + 1)];
}

/** Replace (or add) the extension: withExtension("a.png", "webp") → "a.webp". */
export function withExtension(name: string, ext: string): string {
	return `${splitName(name)[0] || 'file'}.${ext}`;
}

/** Add a suffix before the extension: withSuffix("a.pdf", "-p1") → "a-p1.pdf". */
export function withSuffix(name: string, suffix: string): string {
	const [base, ext] = splitName(name);
	return ext ? `${base}${suffix}.${ext}` : `${base}${suffix}`;
}

/**
 * Make names unique for a ZIP or a batch download, keeping order:
 * ["a.jpg", "a.jpg", "A.jpg"] → ["a.jpg", "a (2).jpg", "A (3).jpg"].
 * Comparison ignores case because most file systems do.
 */
export function uniqueNames(names: string[]): string[] {
	const used = new Set<string>();
	return names.map((name) => {
		let candidate = name;
		for (let n = 2; used.has(candidate.toLowerCase()); n++) {
			const [base, ext] = splitName(name);
			candidate = ext ? `${base} (${n}).${ext}` : `${base} (${n})`;
		}
		used.add(candidate.toLowerCase());
		return candidate;
	});
}
