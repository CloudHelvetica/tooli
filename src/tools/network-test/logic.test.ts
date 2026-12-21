import { describe, expect, it } from 'vitest';
import {
	addressKind,
	classifyNat,
	formatMs,
	formatSpeed,
	mbps,
	parseCandidate,
	pingStats,
	routeDescription,
	speedVerdict,
	steadySpeed,
	type Candidate,
} from './logic';

const host = (address: string, port = 50000): Candidate => ({ type: 'host', protocol: 'udp', address, port });
const srflx = (
	address: string,
	port: number,
	relatedPort = 50000,
	relatedAddress = '192.168.1.20',
): Candidate => ({
	type: 'srflx',
	protocol: 'udp',
	address,
	port,
	relatedAddress,
	relatedPort,
});

describe('parseCandidate', () => {
	it('reads host, reflexive and TCP candidates', () => {
		expect(parseCandidate('candidate:1 1 udp 2113937151 192.168.1.20 50000 typ host generation 0')).toEqual(
			host('192.168.1.20'),
		);
		expect(
			parseCandidate(
				'candidate:842163049 1 UDP 1677729535 203.0.113.7 61234 typ srflx raddr 192.168.1.20 rport 50000',
			),
		).toEqual(srflx('203.0.113.7', 61234));
		expect(parseCandidate('a=candidate:3 1 tcp 1518280447 10.0.0.5 9 typ host tcptype active')).toMatchObject(
			{
				protocol: 'tcp',
				type: 'host',
			},
		);
		expect(parseCandidate('candidate:4 1 udp 1 abc.local 5 typ host')?.address).toBe('abc.local');
		expect(parseCandidate('')).toBeUndefined();
		expect(parseCandidate('candidate:1 1 udp 1 1.2.3.4 x typ host')).toBeUndefined();
	});
});

describe('addressKind', () => {
	it('sorts addresses into kinds', () => {
		expect(addressKind('192.168.1.5')).toBe('private');
		expect(addressKind('10.1.2.3')).toBe('private');
		expect(addressKind('172.20.0.1')).toBe('private');
		expect(addressKind('172.32.0.1')).toBe('public');
		expect(addressKind('100.72.1.1')).toBe('cgnat');
		expect(addressKind('169.254.1.1')).toBe('link-local');
		expect(addressKind('8.8.8.8')).toBe('public');
		expect(addressKind('2001:db8::1')).toBe('public');
		expect(addressKind('fe80::1')).toBe('link-local');
		expect(addressKind('fd12::1')).toBe('private');
		expect(addressKind('3f2a-11.local')).toBe('hidden');
	});
});

describe('classifyNat', () => {
	it('recognises a friendly NAT when every server sees the same mapping', () => {
		const report = classifyNat([host('192.168.1.20'), srflx('203.0.113.7', 61234)], 3);
		expect(report.kind).toBe('friendly');
		expect(report.publicAddresses).toEqual(['203.0.113.7']);
		expect(report.localAddresses).toEqual(['192.168.1.20']);
		expect(report.ipv6).toBe(false);
	});

	it('recognises a symmetric NAT when the public port changes per server', () => {
		const report = classifyNat(
			[host('192.168.1.20'), srflx('203.0.113.7', 61234), srflx('203.0.113.7', 40001)],
			3,
		);
		expect(report.kind).toBe('strict');
		expect(report.title).toMatch(/symmetric/);
	});

	it('does not confuse two local sockets with a symmetric NAT', () => {
		const report = classifyNat(
			[
				host('192.168.1.20', 50000),
				host('192.168.1.20', 50001),
				srflx('203.0.113.7', 61234, 50000),
				srflx('203.0.113.7', 61235, 50001),
			],
			2,
		);
		expect(report.kind).toBe('friendly');
	});

	it('handles public addresses, hidden local ones, IPv6 and carrier NAT', () => {
		expect(
			classifyNat([host('203.0.113.7'), srflx('203.0.113.7', 50000, 50000, '203.0.113.7')], 2).kind,
		).toBe('none');
		const hidden = classifyNat([host('ab12.local'), srflx('203.0.113.7', 61234, 0, '0.0.0.0')], 2);
		expect(hidden.localHidden).toBe(true);
		expect(hidden.localAddresses).toEqual([]);
		expect(hidden.kind).toBe('friendly');
		const six = classifyNat([host('2001:db8::5'), srflx('2001:db8::5', 50000, 50000, '2001:db8::5')], 2);
		expect(six).toMatchObject({ kind: 'friendly', ipv6: true });
		expect(classifyNat([host('100.70.0.9'), srflx('203.0.113.7', 1)], 2).carrierNat).toBe(true);
		const both = classifyNat([srflx('2001:db8::5', 1), srflx('203.0.113.7', 2)], 2);
		expect(both.publicAddresses).toEqual(['203.0.113.7', '2001:db8::5']);
	});

	it('says when it cannot tell', () => {
		expect(classifyNat([host('192.168.1.20')], 0).kind).toBe('blocked');
		expect(classifyNat([], 0).kind).toBe('unknown');
		expect(classifyNat([host('192.168.1.20'), srflx('203.0.113.7', 61234)], 1).kind).toBe('unknown');
	});
});

describe('speed and ping', () => {
	it('computes and formats speeds', () => {
		expect(mbps(1_250_000, 1000)).toBe(10);
		expect(mbps(1, 0)).toBe(0);
		expect(formatSpeed(1234)).toBe('1.23 Gbit/s');
		expect(formatSpeed(312.4)).toBe('312 Mbit/s');
		expect(formatSpeed(42.25)).toBe('42.3 Mbit/s');
		expect(formatSpeed(3.14159)).toBe('3.14 Mbit/s');
		expect(formatSpeed(0.25)).toBe('250 kbit/s');
		expect(speedVerdict(600)).toMatch(/Very fast/);
		expect(speedVerdict(30)).toMatch(/Good/);
		expect(speedVerdict(1)).toMatch(/Slow/);
	});

	it('takes the steady speed, ignoring ramp-up', () => {
		const sample = (megabits: number) => ({ bytes: (megabits * 1_000_000) / 8 / 4, ms: 250 });
		expect(steadySpeed([sample(5), sample(100), sample(102), sample(98), sample(100)])).toBe(100);
		expect(steadySpeed([sample(40), sample(60)])).toBe(50);
		expect(steadySpeed([])).toBe(0);
	});

	it('summarises pings with jitter and loss', () => {
		const stats = pingStats([10, 12, undefined, 11, 15]);
		expect(stats).toMatchObject({ sent: 5, received: 4, min: 10, max: 15, average: 12 });
		expect(stats.jitter).toBeCloseTo((2 + 1 + 4) / 3);
		expect(stats.loss).toBeCloseTo(0.2);
		expect(pingStats([undefined, undefined])).toEqual({ sent: 2, received: 0, loss: 1 });
		expect(formatMs(1.234)).toBe('1.2 ms');
		expect(formatMs(48.6)).toBe('49 ms');
		expect(formatMs(undefined)).toBe('—');
	});

	it('describes the route', () => {
		expect(
			routeDescription({ type: 'host', address: 'a.local' }, { type: 'host', address: '192.168.1.9' }),
		).toMatch(/local network/);
		expect(
			routeDescription({ type: 'srflx', address: '203.0.113.7' }, { type: 'srflx', address: '198.51.100.2' }),
		).toMatch(/across the internet/);
		expect(
			routeDescription({ type: 'prflx', address: '192.168.1.4' }, { type: 'host', address: '192.168.1.9' }),
		).toMatch(/local network/);
		expect(routeDescription({ type: 'relay' }, { type: 'host' })).toMatch(/relay/);
		expect(routeDescription(undefined, undefined)).toBe('');
	});
});
