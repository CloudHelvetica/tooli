/** IPv4 subnet maths. Addresses are unsigned 32-bit integers. */

export function parseIp(text: string, what = 'address'): number {
	const trimmed = text.trim();
	const parts = trimmed.split('.');
	if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) {
		throw new Error(
			`"${trimmed}" is not a valid IPv4 ${what} (expected four numbers 0–255, e.g. 192.168.1.10).`,
		);
	}
	return parts.reduce((acc, p) => ((acc << 8) | Number(p)) >>> 0, 0);
}

export function formatIp(n: number): string {
	return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function prefixToMask(prefix: number): number {
	return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** Parse a prefix length ("24", "/24") or a dotted subnet mask ("255.255.255.0") into a prefix length. */
export function parseMask(text: string): number {
	const value = text.trim().replace(/^\//, '');
	if (/^\d{1,2}$/.test(value)) {
		const prefix = Number(value);
		if (prefix > 32) throw new Error(`Prefix length /${prefix} is out of range (0–32).`);
		return prefix;
	}
	const mask = parseIp(value, 'subnet mask');
	const inverted = ~mask >>> 0;
	// A valid mask is ones followed by zeros, so its inverse + 1 is a power of two.
	if ((inverted & (inverted + 1)) !== 0) {
		throw new Error(
			`${value} is not a valid subnet mask: the 1-bits must be contiguous (e.g. 255.255.255.0, not 255.0.255.0).`,
		);
	}
	return 32 - Math.log2(inverted + 1);
}

/**
 * Parse "192.168.1.10/24", "192.168.1.10 255.255.255.0" or "192.168.1.10" plus a separate mask.
 * A non-empty `mask` wins over one written in `text`.
 */
export function parseInput(text: string, mask = ''): { ip: number; prefix: number } {
	const raw = text.trim();
	if (!raw) throw new Error('Enter an IPv4 address with a prefix, e.g. 192.168.1.10/24.');
	const split = raw.search(/[/\s]/);
	const ipText = split === -1 ? raw : raw.slice(0, split);
	let prefix = split === -1 ? null : parseMask(raw.slice(split));
	if (mask.trim()) prefix = parseMask(mask);
	const ip = parseIp(ipText);
	if (prefix === null)
		throw new Error('Add a prefix length (e.g. /24) or a subnet mask (e.g. 255.255.255.0).');
	return { ip, prefix };
}

export interface Subnet {
	ip: number;
	prefix: number;
	mask: number;
	wildcard: number;
	network: number;
	broadcast: number;
	first: number;
	last: number;
	total: number;
	usable: number;
}

/** A /31 is a point-to-point link with two usable addresses (RFC 3021); a /32 is a single host. */
export function calculate(ip: number, prefix: number): Subnet {
	const mask = prefixToMask(prefix);
	const wildcard = ~mask >>> 0;
	const network = (ip & mask) >>> 0;
	const broadcast = (network | wildcard) >>> 0;
	const total = 2 ** (32 - prefix);
	if (prefix >= 31)
		return {
			ip,
			prefix,
			mask,
			wildcard,
			network,
			broadcast,
			first: network,
			last: broadcast,
			total,
			usable: total,
		};
	return {
		ip,
		prefix,
		mask,
		wildcard,
		network,
		broadcast,
		first: network + 1,
		last: broadcast - 1,
		total,
		usable: total - 2,
	};
}

export function ipClass(ip: number): string {
	const first = ip >>> 24;
	if (first < 128) return 'A';
	if (first < 192) return 'B';
	if (first < 224) return 'C';
	if (first < 240) return 'D (multicast)';
	return 'E (reserved)';
}

const RANGES = (
	[
		['255.255.255.255', 32, 'Limited broadcast'],
		['0.0.0.0', 8, '"This network" (RFC 1122)'],
		['10.0.0.0', 8, 'Private (RFC 1918)'],
		['100.64.0.0', 10, 'Carrier-grade NAT / shared address space (RFC 6598)'],
		['127.0.0.0', 8, 'Loopback'],
		['169.254.0.0', 16, 'Link-local (APIPA)'],
		['172.16.0.0', 12, 'Private (RFC 1918)'],
		['192.0.0.0', 24, 'IETF protocol assignments'],
		['192.0.2.0', 24, 'Documentation (TEST-NET-1)'],
		['192.168.0.0', 16, 'Private (RFC 1918)'],
		['198.18.0.0', 15, 'Benchmarking (RFC 2544)'],
		['198.51.100.0', 24, 'Documentation (TEST-NET-2)'],
		['203.0.113.0', 24, 'Documentation (TEST-NET-3)'],
		['224.0.0.0', 4, 'Multicast'],
		['240.0.0.0', 4, 'Reserved (future use)'],
	] as const
).map(([base, prefix, label]) => ({ base: parseIp(base), mask: prefixToMask(prefix), label }));

export function addressType(ip: number): string {
	return RANGES.find(({ base, mask }) => (ip & mask) >>> 0 === base)?.label ?? 'Public';
}

/** 32 bits as dotted octets, split at the prefix: [network bits, host bits]. */
export function toBinary(value: number, prefix: number): [string, string] {
	const bits = value.toString(2).padStart(32, '0');
	const dotted = (from: number, to: number) => {
		let out = '';
		for (let i = from; i < to; i++) out += (i > 0 && i % 8 === 0 ? '.' : '') + bits[i];
		return out;
	};
	return [dotted(0, prefix), dotted(prefix, 32)];
}

export interface Details {
	subnet: Subnet;
	rows: { label: string; value: string }[];
	binary: { label: string; bits: [string, string] }[];
}

export function describe(text: string, mask = ''): Details {
	const { ip, prefix } = parseInput(text, mask);
	const s = calculate(ip, prefix);
	const broadcast =
		prefix === 32
			? 'None (single host /32)'
			: prefix === 31
				? 'None (point-to-point /31, RFC 3021)'
				: formatIp(s.broadcast);
	return {
		subnet: s,
		rows: [
			{ label: 'CIDR notation', value: `${formatIp(s.network)}/${prefix}` },
			{ label: 'Network address', value: formatIp(s.network) },
			{ label: 'Broadcast address', value: broadcast },
			{ label: 'First usable host', value: formatIp(s.first) },
			{ label: 'Last usable host', value: formatIp(s.last) },
			{ label: 'Usable hosts', value: s.usable.toLocaleString('en-US') },
			{ label: 'Total addresses', value: s.total.toLocaleString('en-US') },
			{ label: 'Subnet mask', value: formatIp(s.mask) },
			{ label: 'Wildcard mask', value: formatIp(s.wildcard) },
			{ label: 'Prefix length', value: `/${prefix}` },
			{ label: 'IP class', value: ipClass(ip) },
			{ label: 'Address type', value: addressType(ip) },
			{ label: 'IP (hex)', value: `0x${ip.toString(16).toUpperCase().padStart(8, '0')}` },
			{ label: 'IP (integer)', value: String(ip) },
			{ label: 'Reverse DNS (PTR)', value: `${formatIp(ip).split('.').reverse().join('.')}.in-addr.arpa` },
		],
		binary: [
			{ label: 'IP address', bits: toBinary(ip, prefix) },
			{ label: 'Subnet mask', bits: toBinary(s.mask, prefix) },
			{ label: 'Network', bits: toBinary(s.network, prefix) },
		],
	};
}

export const MAX_SPLIT_ROWS = 256;

export interface SplitRow {
	cidr: string;
	range: string;
	broadcast: string;
}

/** Split `network/prefix` into subnets of `newPrefix`; at most `limit` rows are returned. */
export function split(
	network: number,
	prefix: number,
	newPrefix: number,
	limit = MAX_SPLIT_ROWS,
): { count: number; rows: SplitRow[] } {
	if (newPrefix <= prefix || newPrefix > 32)
		throw new Error(`Choose a prefix between /${prefix + 1} and /32 to split a /${prefix}.`);
	const count = 2 ** (newPrefix - prefix);
	const step = 2 ** (32 - newPrefix);
	const rows: SplitRow[] = [];
	for (let i = 0; i < Math.min(count, limit); i++) {
		const sub = calculate(network + i * step, newPrefix);
		rows.push({
			cidr: `${formatIp(sub.network)}/${newPrefix}`,
			range: sub.first === sub.last ? formatIp(sub.first) : `${formatIp(sub.first)} – ${formatIp(sub.last)}`,
			broadcast: newPrefix >= 31 ? '—' : formatIp(sub.broadcast),
		});
	}
	return { count, rows };
}
