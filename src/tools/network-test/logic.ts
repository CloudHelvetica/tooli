/**
 * Pure helpers for the network test: reading ICE candidates, working out what kind of NAT sits
 * between this device and the internet, and turning raw byte counts and ping times into results.
 */

export interface Candidate {
	type: 'host' | 'srflx' | 'prflx' | 'relay';
	protocol: 'udp' | 'tcp';
	address: string;
	port: number;
	/** For server-reflexive candidates: the local address and port the mapping belongs to. */
	relatedAddress?: string;
	relatedPort?: number;
}

/** Parse an ICE candidate line ("candidate:842163049 1 udp 1677729535 203.0.113.7 51234 typ srflx raddr …"). */
export function parseCandidate(line: string): Candidate | undefined {
	const parts = line
		.trim()
		.replace(/^a=/, '')
		.replace(/^candidate:/, '')
		.split(/\s+/);
	if (parts.length < 8 || parts[6] !== 'typ') return undefined;
	const protocol = parts[2]!.toLowerCase();
	const type = parts[7]!;
	const port = Number(parts[5]);
	if ((protocol !== 'udp' && protocol !== 'tcp') || !Number.isInteger(port)) return undefined;
	if (type !== 'host' && type !== 'srflx' && type !== 'prflx' && type !== 'relay') return undefined;
	const candidate: Candidate = { type, protocol, address: parts[4]!, port };
	for (let i = 8; i + 1 < parts.length; i += 2) {
		if (parts[i] === 'raddr') candidate.relatedAddress = parts[i + 1];
		else if (parts[i] === 'rport') candidate.relatedPort = Number(parts[i + 1]);
	}
	return candidate;
}

export type AddressKind = 'private' | 'cgnat' | 'link-local' | 'loopback' | 'public' | 'hidden' | 'unknown';

/** What sort of address this is. Browsers hide local addresses behind random ".local" names. */
export function addressKind(address: string): AddressKind {
	if (address.endsWith('.local')) return 'hidden';
	const v4 = address.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
		if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
		if (a === 169 && b === 254) return 'link-local';
		if (a === 127) return 'loopback';
		return 'public';
	}
	if (address.includes(':')) {
		const lower = address.toLowerCase();
		if (lower === '::1') return 'loopback';
		if (/^fe[89ab]/.test(lower)) return 'link-local';
		if (/^f[cd]/.test(lower)) return 'private';
		return 'public';
	}
	return 'unknown';
}

export const isIpv6 = (address: string) => address.includes(':');

export type NatKind = 'none' | 'friendly' | 'strict' | 'blocked' | 'unknown';

export interface NatReport {
	kind: NatKind;
	/** One line naming the situation. */
	title: string;
	/** What it means in practice. */
	detail: string;
	/** Public addresses seen from outside, most relevant first (IPv4, then IPv6). */
	publicAddresses: string[];
	localAddresses: string[];
	/** Local addresses are hidden behind .local names by the browser. */
	localHidden: boolean;
	ipv6: boolean;
	/** The carrier shares one public address between customers (100.64.0.0/10). */
	carrierNat: boolean;
}

/**
 * Classify the NAT from the candidates one connection gathered while asking several STUN servers.
 * One local socket asks every server: if they all see the same public port, the router reuses its
 * mapping for every destination (easy to connect to); if each sees a different port, the mapping
 * depends on the destination (a "symmetric" NAT, hard to connect to directly).
 * `serversAnswered` is how many separate STUN servers replied at all.
 */
export function classifyNat(candidates: readonly Candidate[], serversAnswered: number): NatReport {
	const udp = candidates.filter((c) => c.protocol === 'udp');
	const hosts = udp.filter((c) => c.type === 'host');
	const reflexive = udp.filter((c) => c.type === 'srflx');
	const localAddresses = [...new Set(hosts.map((c) => c.address).filter((a) => addressKind(a) !== 'hidden'))];
	const publicAddresses = [...new Set(reflexive.map((c) => c.address))].sort(
		(a, b) => Number(isIpv6(a)) - Number(isIpv6(b)),
	);
	const base: Omit<NatReport, 'kind' | 'title' | 'detail'> = {
		publicAddresses,
		localAddresses,
		localHidden: hosts.some((c) => addressKind(c.address) === 'hidden'),
		ipv6:
			reflexive.some((c) => isIpv6(c.address)) ||
			hosts.some((c) => isIpv6(c.address) && addressKind(c.address) === 'public'),
		carrierNat: localAddresses.some((a) => addressKind(a) === 'cgnat'),
	};

	const v4 = reflexive.filter((c) => !isIpv6(c.address));
	if (!reflexive.length) {
		return {
			...base,
			kind: candidates.length ? 'blocked' : 'unknown',
			title: candidates.length ? 'No answer from outside' : 'Nothing to go on',
			detail: candidates.length
				? 'No STUN server replied. Either this device is offline, or the network blocks UDP (some offices, hotels and VPNs do). Direct connections to other networks won’t work from here; ones on the same network still can.'
				: 'The browser gave no network information at all. WebRTC may be switched off by a setting or an extension.',
		};
	}
	if (!v4.length) {
		return {
			...base,
			kind: 'friendly',
			title: 'IPv6 only, no address translation seen',
			detail:
				'This device reached the servers over IPv6, which normally needs no translation. Direct connections usually work, as long as a firewall allows them.',
		};
	}
	// Group by the local socket each mapping belongs to.
	const mappings = new Map<string, Set<string>>();
	for (const c of v4) {
		const key = `${c.relatedAddress ?? ''}:${c.relatedPort ?? ''}`;
		if (!mappings.has(key)) mappings.set(key, new Set());
		mappings.get(key)!.add(`${c.address}:${c.port}`);
	}
	const varies = [...mappings.values()].some((seen) => seen.size > 1);
	if (varies) {
		return {
			...base,
			kind: 'strict',
			title: 'Strict NAT (symmetric)',
			detail:
				'The router gives this device a different public port for every server it talks to, so another device can’t guess where to reach it. Direct connections to other networks often fail and need a relay; calls and games may report a “strict” NAT. Connections within the same network are unaffected.',
		};
	}
	if (v4.some((c) => localAddresses.includes(c.address))) {
		return {
			...base,
			kind: 'none',
			title: 'No NAT: a public address',
			detail:
				'This device has a public address of its own. Other devices can reach it directly unless a firewall stops them.',
		};
	}
	if (serversAnswered < 2) {
		return {
			...base,
			kind: 'unknown',
			title: 'Behind a NAT; type not confirmed',
			detail:
				'Only one STUN server replied, and telling an easy NAT from a strict one takes two. Try again in a moment.',
		};
	}
	return {
		...base,
		kind: 'friendly',
		title: 'Friendly NAT (consistent mapping)',
		detail:
			'The router keeps one public port for this device whichever server it talks to, so other devices can find it. Direct connections for calls, games and file transfers usually work.',
	};
}

// ---- Speed ------------------------------------------------------------------------------------

/** Megabits per second, for `bytes` moved in `ms` milliseconds. */
export function mbps(bytes: number, ms: number): number {
	return ms > 0 ? (bytes * 8) / 1_000_000 / (ms / 1000) : 0;
}

export function formatSpeed(value: number): string {
	if (value >= 1000) return `${(value / 1000).toFixed(2)} Gbit/s`;
	if (value >= 100) return `${value.toFixed(0)} Mbit/s`;
	if (value >= 10) return `${value.toFixed(1)} Mbit/s`;
	if (value >= 1) return `${value.toFixed(2)} Mbit/s`;
	return `${(value * 1000).toFixed(0)} kbit/s`;
}

export interface PingStats {
	sent: number;
	received: number;
	/** Milliseconds; undefined when nothing came back. */
	min?: number;
	average?: number;
	max?: number;
	/** Average change between consecutive round trips. */
	jitter?: number;
	/** Fraction of pings with no reply, 0 to 1. */
	loss: number;
}

/** Summarise round-trip times; `undefined` entries are pings that got no reply. */
export function pingStats(times: readonly (number | undefined)[]): PingStats {
	const got = times.filter((t): t is number => t !== undefined);
	const stats: PingStats = {
		sent: times.length,
		received: got.length,
		loss: times.length ? 1 - got.length / times.length : 0,
	};
	if (!got.length) return stats;
	stats.min = Math.min(...got);
	stats.max = Math.max(...got);
	stats.average = got.reduce((sum, t) => sum + t, 0) / got.length;
	let change = 0;
	for (let i = 1; i < got.length; i++) change += Math.abs(got[i]! - got[i - 1]!);
	stats.jitter = got.length > 1 ? change / (got.length - 1) : 0;
	return stats;
}

export function formatMs(value: number | undefined): string {
	if (value === undefined) return '—';
	return value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value)} ms`;
}

/**
 * The steady speed from samples of bytes received per interval: the median of the samples after
 * the first, which is skewed by ramp-up. Falls back to the overall average for short runs.
 */
export function steadySpeed(samples: readonly { bytes: number; ms: number }[]): number {
	const rates = samples
		.slice(samples.length > 3 ? 1 : 0)
		.filter((s) => s.ms > 0)
		.map((s) => mbps(s.bytes, s.ms))
		.sort((a, b) => a - b);
	if (!rates.length) return 0;
	const mid = rates.length >> 1;
	return rates.length % 2 ? rates[mid]! : (rates[mid - 1]! + rates[mid]!) / 2;
}

/** What a speed is good for, in plain words. */
export function speedVerdict(value: number): string {
	if (value >= 500) return 'Very fast: big backups and disk images move quickly.';
	if (value >= 100) return 'Fast: fine for 4K video and large file copies.';
	if (value >= 25) return 'Good: fine for HD video and everyday file sharing.';
	if (value >= 5) return 'Modest: video calls work, large files take a while.';
	return 'Slow: expect waits for anything but small files.';
}

/** How the two devices reach each other, from the selected candidate pair. */
export function routeDescription(
	local?: Candidate | { type: string; address?: string },
	remote?: { type: string; address?: string },
): string {
	if (!local || !remote) return '';
	if (local.type === 'relay' || remote.type === 'relay') {
		return 'Through a relay server, so this measures the relay, not your network.';
	}
	const kinds = [local.address, remote.address].map((a) => (a ? addressKind(a) : 'unknown'));
	const onLan =
		(local.type === 'host' && remote.type === 'host') ||
		kinds.every((k) => k === 'private' || k === 'hidden' || k === 'link-local' || k === 'loopback');
	return onLan
		? 'Directly, over your local network: this measures your Wi-Fi or cabling.'
		: 'Directly, across the internet: this measures the slower of the two internet connections.';
}
