import {
	findSecrets,
	maskValue,
	PERSONAL_KINDS,
	SECRET_KINDS,
	SEVERITY_ORDER,
	FINANCIAL_KINDS,
	type SecretKind,
	type Severity,
} from '~/lib/secrets';

export interface ScanFinding {
	label: string;
	kind: SecretKind;
	severity: Severity;
	/** 1-based. */
	line: number;
	column: number;
	/** The secret with most of it hidden. */
	masked: string;
	/** The line it is on, with every finding on that line masked, shortened around this one. */
	excerpt: string;
	/** Another occurrence of a value found earlier. */
	repeat: boolean;
}

export interface ScanResult {
	findings: ScanFinding[];
	counts: Record<Severity, number>;
	lines: number;
}

export interface ScanOptions {
	/** Also report emails, phone numbers and IP addresses. */
	personal?: boolean;
	/** Report random-looking strings that match no known format. */
	entropy?: boolean;
}

const EXCERPT_LENGTH = 140;

/** Find secrets in a config file, source code or logs. */
export function scan(text: string, options: ScanOptions = {}): ScanResult {
	const kinds: SecretKind[] = [...SECRET_KINDS, ...FINANCIAL_KINDS];
	if (options.entropy !== false) kinds.push('entropy');
	if (options.personal) kinds.push(...PERSONAL_KINDS);
	const found = findSecrets(text, { kinds });

	const lineStarts = [0];
	for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
	const lineOf = (index: number) => {
		let lo = 0;
		let hi = lineStarts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (lineStarts[mid]! <= index) lo = mid;
			else hi = mid - 1;
		}
		return lo;
	};

	// Which findings touch each line, so every excerpt can mask all of them.
	const byLine = new Map<number, typeof found>();
	for (const finding of found) {
		const last = lineOf(Math.max(finding.start, finding.end - 1));
		for (let line = lineOf(finding.start); line <= last; line++) {
			const bucket = byLine.get(line);
			if (bucket) bucket.push(finding);
			else byLine.set(line, [finding]);
		}
	}

	const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
	const findings: ScanFinding[] = found.map((finding) => {
		const lineIndex = lineOf(finding.start);
		const lineStart = lineStarts[lineIndex]!;
		const lineEnd = (lineStarts[lineIndex + 1] ?? text.length + 1) - 1;
		// Mask every finding that touches this line, so the excerpt never shows a secret.
		let excerpt = '';
		let cursor = lineStart;
		let offset = 0;
		for (const other of byLine.get(lineIndex)!) {
			const start = Math.max(other.start, lineStart);
			const end = Math.min(other.end, lineEnd);
			const mask = maskValue(other.value, other.kind);
			excerpt += text.slice(cursor, start);
			if (other === finding) offset = excerpt.length;
			excerpt += mask;
			cursor = end;
		}
		excerpt += text.slice(cursor, lineEnd);
		excerpt = excerpt.replace(/\r$/, '');
		counts[finding.severity]++;
		return {
			label: finding.label,
			kind: finding.kind,
			severity: finding.severity,
			line: lineIndex + 1,
			column: finding.start - lineStart + 1,
			masked: maskValue(finding.value, finding.kind),
			excerpt: shorten(excerpt, offset),
			repeat: finding.repeat ?? false,
		};
	});

	findings.sort(
		(a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.line - b.line,
	);
	return { findings, counts, lines: lineStarts.length };
}

function shorten(line: string, focus: number): string {
	const trimmed = line.trim();
	const lead = line.length - line.trimStart().length;
	const at = Math.max(0, focus - lead);
	if (trimmed.length <= EXCERPT_LENGTH) return trimmed;
	const start = Math.max(0, Math.min(at - 40, trimmed.length - EXCERPT_LENGTH));
	const end = start + EXCERPT_LENGTH;
	return `${start > 0 ? '…' : ''}${trimmed.slice(start, end)}${end < trimmed.length ? '…' : ''}`;
}

/** "2 critical, 1 high" */
export function describeCounts(counts: Record<Severity, number>): string {
	return SEVERITY_ORDER.filter((s) => counts[s] > 0)
		.map((s) => `${counts[s]} ${s}`)
		.join(', ');
}

/** Whether a file's first bytes look like binary data rather than text. */
export function looksBinary(sample: Uint8Array): boolean {
	return sample.includes(0);
}
