/** Display helpers for the Git viewer. Pure. */
import { structuredPatch } from 'diff';
import type { FileChange, Person } from './repo';

/** The subject: the first line of a commit message. */
export function shortMessage(message: string): string {
	return message.trim().split('\n')[0]?.trim() || '(no message)';
}

export function changeSummary(changes: readonly FileChange[]): string {
	const count = (status: FileChange['status']) => changes.filter((c) => c.status === status).length;
	const parts = [
		[count('added'), 'added'],
		[count('modified'), 'changed'],
		[count('deleted'), 'deleted'],
	] as const;
	return (
		parts
			.filter(([n]) => n)
			.map(([n, label]) => `${n.toLocaleString()} ${label}`)
			.join(', ') || 'no file changes'
	);
}

/** The time on the author's own clock, e.g. "2026-01-01 10:00 +0100". */
export function formatWhen(person: Person): string {
	const sign = person.zone.startsWith('-') ? -1 : 1;
	const minutes = sign * (Number(person.zone.slice(1, 3)) * 60 + Number(person.zone.slice(3, 5)));
	const local = new Date((person.time + minutes * 60) * 1000);
	if (Number.isNaN(local.getTime())) return '';
	return `${local.toISOString().slice(0, 16).replace('T', ' ')} ${person.zone}`;
}

export function isBinary(bytes: Uint8Array): boolean {
	return bytes.subarray(0, 8000).includes(0);
}

export interface DiffLine {
	kind: 'hunk' | 'context' | 'added' | 'removed';
	text: string;
	/** Line numbers in the old and new file. */
	before?: number;
	after?: number;
}

export interface Diff {
	lines: DiffLine[];
	added: number;
	removed: number;
}

/** A unified diff of two texts, three lines of context, as rows ready to draw. */
export function unifiedDiff(before: string, after: string): Diff {
	const patch = structuredPatch('a', 'b', before, after, '', '', { context: 3 });
	const lines: DiffLine[] = [];
	let added = 0;
	let removed = 0;
	for (const hunk of patch.hunks) {
		lines.push({
			kind: 'hunk',
			text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
		});
		let oldLine = hunk.oldStart;
		let newLine = hunk.newStart;
		for (const line of hunk.lines) {
			const text = line.slice(1);
			if (line.startsWith('+')) {
				lines.push({ kind: 'added', text, after: newLine++ });
				added++;
			} else if (line.startsWith('-')) {
				lines.push({ kind: 'removed', text, before: oldLine++ });
				removed++;
			} else if (line.startsWith(' ')) {
				lines.push({ kind: 'context', text, before: oldLine++, after: newLine++ });
			}
		}
	}
	return { lines, added, removed };
}
