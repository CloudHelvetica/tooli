/** DNS-over-HTTPS resolvers that expose a JSON API. */
export const RESOLVERS = {
	cloudflare: { label: 'Cloudflare (1.1.1.1)', endpoint: 'https://cloudflare-dns.com/dns-query' },
	google: { label: 'Google (8.8.8.8)', endpoint: 'https://dns.google/resolve' },
} as const;

export type ResolverId = keyof typeof RESOLVERS;

/** Record types offered in the UI, with their numeric codes. */
export const RECORD_TYPES = {
	A: 1,
	AAAA: 28,
	CNAME: 5,
	MX: 15,
	TXT: 16,
	NS: 2,
	SOA: 6,
	CAA: 257,
	SRV: 33,
	PTR: 12,
} as const;

export type RecordType = keyof typeof RECORD_TYPES;

/** Types that can show up in answers but are not offered as queries. */
const EXTRA_TYPES: Record<number, string> = {
	39: 'DNAME',
	43: 'DS',
	46: 'RRSIG',
	47: 'NSEC',
	48: 'DNSKEY',
	50: 'NSEC3',
	64: 'SVCB',
	65: 'HTTPS',
};

const RCODES = [
	'NOERROR',
	'FORMERR',
	'SERVFAIL',
	'NXDOMAIN',
	'NOTIMP',
	'REFUSED',
	'YXDOMAIN',
	'YXRRSET',
	'NXRRSET',
	'NOTAUTH',
	'NOTZONE',
];

const RCODE_HINTS: Record<string, string> = {
	NOERROR: 'The query succeeded.',
	FORMERR: 'The resolver could not interpret the query.',
	SERVFAIL: 'The resolver failed to get an answer (often a DNSSEC or nameserver problem).',
	NXDOMAIN: 'This domain does not exist.',
	NOTIMP: 'The resolver does not support this kind of query.',
	REFUSED: 'The resolver refused to answer this query.',
};

export function isRecordType(value: string): value is RecordType {
	return Object.hasOwn(RECORD_TYPES, value);
}

/** Numeric record type → name, e.g. 28 → "AAAA". Unknown types become "TYPE123". */
export function typeName(code: number): string {
	for (const [name, n] of Object.entries(RECORD_TYPES)) if (n === code) return name;
	return EXTRA_TYPES[code] ?? `TYPE${code}`;
}

/** Numeric response code → name, e.g. 3 → "NXDOMAIN". */
export function rcodeName(code: number): string {
	return RCODES[code] ?? `RCODE${code}`;
}

export function rcodeHint(name: string): string {
	return RCODE_HINTS[name] ?? '';
}

/**
 * Turn whatever the user pasted (a URL, an email address, a name with a
 * trailing dot…) into a bare lowercase hostname, or throw if it is not one.
 */
export function normalizeDomain(input: string): string {
	let host = input.trim().toLowerCase();
	if (!host) throw new Error('Enter a domain name, e.g. example.com.');
	host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // scheme
	host = host.replace(/[/?#].*$/, ''); // path, query, fragment
	host = host.replace(/^.*@/, ''); // userinfo or email local part
	host = host.replace(/:\d*$/, ''); // port
	host = host.replace(/\.$/, ''); // trailing root dot
	if (!host) throw new Error('Enter a domain name, e.g. example.com.');
	// eslint-disable-next-line no-control-regex
	if (/[^\x00-\x7f]/.test(host)) {
		// Internationalised name → punycode, using the URL parser built into every runtime.
		try {
			host = new URL(`http://${host}`).hostname;
		} catch {
			throw new Error(`"${input.trim()}" is not a valid domain name.`);
		}
	}
	if (host.length > 253) throw new Error('Domain names can be at most 253 characters long.');
	for (const label of host.split('.')) {
		if (!label) throw new Error('Domain name has an empty label (two dots in a row?).');
		if (label.length > 63) throw new Error(`Label "${label.slice(0, 20)}…" is longer than 63 characters.`);
		if (!/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/.test(label)) {
			throw new Error(`"${label}" is not a valid domain label (use letters, digits, hyphens).`);
		}
	}
	return host;
}

/** Reverse-lookup name for an IP address (`in-addr.arpa` / `ip6.arpa`), or `null` if `input` is not an IP. */
export function reverseName(input: string): string | null {
	const ip = input.trim().toLowerCase().replace(/^\[|\]$/g, '');
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
	if (v4) {
		const octets = v4.slice(1).map(Number);
		if (octets.some((o) => o > 255)) return null;
		return `${octets.reverse().join('.')}.in-addr.arpa`;
	}
	if (!/^[0-9a-f:]+$/.test(ip) || !ip.includes(':')) return null;
	const halves = ip.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const tail = halves[1] ? halves[1].split(':') : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
	const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
	if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
	const nibbles = groups.map((g) => g.padStart(4, '0')).join('');
	return `${[...nibbles].reverse().join('.')}.ip6.arpa`;
}

/** The name to actually query: PTR lookups accept a plain IP address. */
export function queryName(input: string, type: RecordType): string {
	if (type === 'PTR') {
		const reversed = reverseName(input);
		if (reversed) return reversed;
	}
	return normalizeDomain(input);
}

export function buildQueryUrl(resolver: ResolverId, name: string, type: RecordType): string {
	const url = new URL(RESOLVERS[resolver].endpoint);
	url.searchParams.set('name', name);
	url.searchParams.set('type', type);
	return url.toString();
}

export interface DnsRecord {
	name: string;
	type: string;
	ttl: number;
	data: string;
}

export interface DnsResult {
	/** RCODE name, e.g. "NOERROR" or "NXDOMAIN". */
	status: string;
	ok: boolean;
	/** DNSSEC-validated by the resolver. */
	authenticated: boolean;
	answers: DnsRecord[];
	/** Authority section — usually the zone's SOA when there are no answers. */
	authority: DnsRecord[];
	comment: string;
}

function parseRecords(value: unknown): DnsRecord[] {
	if (!Array.isArray(value)) return [];
	const records: DnsRecord[] = [];
	for (const item of value) {
		if (typeof item !== 'object' || item === null) continue;
		const r = item as Record<string, unknown>;
		records.push({
			name: String(r.name ?? '').replace(/(.)\.$/, '$1'),
			type: typeof r.type === 'number' ? typeName(r.type) : String(r.type ?? '?'),
			ttl: typeof r.TTL === 'number' ? r.TTL : 0,
			data: String(r.data ?? ''),
		});
	}
	return records;
}

/** Parse the JSON body returned by a DoH JSON API (same shape for Cloudflare and Google). */
export function parseResponse(body: unknown): DnsResult {
	if (typeof body !== 'object' || body === null || typeof (body as { Status?: unknown }).Status !== 'number') {
		throw new Error('The resolver sent a response that is not a DNS JSON answer.');
	}
	const json = body as Record<string, unknown>;
	const status = rcodeName(json.Status as number);
	const comment = Array.isArray(json.Comment) ? json.Comment.join(' ') : String(json.Comment ?? '');
	return {
		status,
		ok: status === 'NOERROR',
		authenticated: json.AD === true,
		answers: parseRecords(json.Answer),
		authority: parseRecords(json.Authority),
		comment,
	};
}

/** Human-friendly TTL, e.g. 3600 → "1h", 90 → "1m 30s". */
export function formatTtl(seconds: number): string {
	if (seconds < 60) return `${seconds}s`;
	const parts: string[] = [];
	const units: [string, number][] = [
		['d', 86400],
		['h', 3600],
		['m', 60],
		['s', 1],
	];
	let rest = seconds;
	for (const [unit, size] of units) {
		const n = Math.floor(rest / size);
		if (n) parts.push(`${n}${unit}`);
		rest -= n * size;
	}
	return parts.slice(0, 2).join(' ');
}
