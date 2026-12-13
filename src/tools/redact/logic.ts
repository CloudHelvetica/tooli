import {
	FINANCIAL_KINDS,
	findSecrets,
	SECRET_KINDS,
	type CustomTerm,
	type Finding,
	type SecretKind,
} from '~/lib/secrets';

/** The categories a user can switch on and off, with the kinds of finding each one covers. */
export const GROUPS = {
	secrets: SECRET_KINDS,
	entropy: ['entropy'],
	email: ['email'],
	phone: ['phone'],
	ip: ['ip'],
	financial: FINANCIAL_KINDS,
} satisfies Record<string, SecretKind[]>;

export type GroupId = keyof typeof GROUPS;

export function kindsFor(groups: Iterable<GroupId>): SecretKind[] {
	return [...groups].flatMap((g) => GROUPS[g]);
}

export interface PlaceholderCount {
	/** e.g. "EMAIL" */
	prefix: string;
	/** Different values replaced. */
	distinct: number;
	/** Places replaced. */
	occurrences: number;
}

export interface Redaction {
	text: string;
	/** Placeholder (e.g. "[EMAIL_1]") → the original value, in order of first appearance. */
	mapping: Map<string, string>;
	counts: PlaceholderCount[];
	findings: Finding[];
}

/** Two spellings of the same value get the same placeholder. */
function identity(finding: Finding): string {
	const { kind, value } = finding;
	let key = value;
	if (kind === 'email' || kind === 'custom') key = value.toLowerCase();
	else if (kind === 'phone') key = value.replace(/[^\d+]/g, '');
	else if (kind === 'card') key = value.replace(/\D/g, '');
	else if (kind === 'iban') key = value.replace(/ /g, '').toUpperCase();
	return `${finding.placeholder}\u0000${key}`;
}

const PLACEHOLDER = /\\?\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*?)_(\d+)\\?\]/g;

/**
 * Replace secrets and personal data with numbered placeholders like `[EMAIL_1]`. The same value
 * always gets the same placeholder, so the text still makes sense to the reader.
 */
export function redact(
	text: string,
	options: { kinds: Iterable<SecretKind>; custom?: CustomTerm[] },
): Redaction {
	const findings = findSecrets(text, { kinds: options.kinds, custom: options.custom });

	// Don't reuse numbers the text already contains, e.g. when redacting a redacted text again.
	const next = new Map<string, number>();
	for (const match of text.matchAll(PLACEHOLDER)) {
		next.set(match[1]!, Math.max(next.get(match[1]!) ?? 1, Number(match[2]) + 1));
	}

	const byIdentity = new Map<string, string>();
	const mapping = new Map<string, string>();
	const counts = new Map<string, PlaceholderCount>();
	let out = '';
	let cursor = 0;
	for (const finding of findings) {
		const id = identity(finding);
		let placeholder = byIdentity.get(id);
		const prefix = finding.placeholder;
		const count = counts.get(prefix) ?? { prefix, distinct: 0, occurrences: 0 };
		counts.set(prefix, count);
		if (!placeholder) {
			const n = next.get(prefix) ?? 1;
			next.set(prefix, n + 1);
			placeholder = `[${prefix}_${n}]`;
			byIdentity.set(id, placeholder);
			mapping.set(placeholder, finding.value);
			count.distinct++;
		}
		count.occurrences++;
		out += text.slice(cursor, finding.start) + placeholder;
		cursor = finding.end;
	}
	out += text.slice(cursor);
	return { text: out, mapping, counts: [...counts.values()], findings };
}

export interface Restoration {
	text: string;
	/** Placeholders put back. */
	restored: number;
	/** Placeholders in the reply that this text never produced. */
	unknown: string[];
}

/** Put the original values back into a reply that uses the placeholders. */
export function restore(text: string, mapping: Map<string, string>): Restoration {
	let restored = 0;
	const unknown = new Set<string>();
	const out = text.replace(PLACEHOLDER, (whole, prefix: string, n: string) => {
		const original = mapping.get(`[${prefix}_${n}]`);
		if (original === undefined) {
			unknown.add(`[${prefix}_${n}]`);
			return whole;
		}
		restored++;
		return original;
	});
	return { text: out, restored, unknown: [...unknown] };
}
