import { describe as group, expect, it } from 'vitest';
import {
	addressType,
	calculate,
	describe,
	formatIp,
	parseInput,
	parseIp,
	parseMask,
	split,
	toBinary,
} from './logic';

const value = (text: string, label: string, mask = '') =>
	describe(text, mask).rows.find((row) => row.label === label)?.value;

group('subnet', () => {
	it('parses and formats addresses', () => {
		expect(parseIp('192.168.1.10')).toBe(0xc0a8010a);
		expect(formatIp(0xc0a8010a)).toBe('192.168.1.10');
		expect(formatIp(parseIp('255.255.255.255'))).toBe('255.255.255.255');
		expect(() => parseIp('256.1.1.1')).toThrow(/not a valid IPv4 address/);
		expect(() => parseIp('1.2.3')).toThrow(/not a valid IPv4 address/);
	});

	it('parses prefixes and masks', () => {
		expect(parseMask('/24')).toBe(24);
		expect(parseMask('8')).toBe(8);
		expect(parseMask('255.255.255.0')).toBe(24);
		expect(parseMask('255.255.255.255')).toBe(32);
		expect(parseMask('0.0.0.0')).toBe(0);
		expect(() => parseMask('/33')).toThrow(/out of range/);
		expect(() => parseMask('255.0.255.0')).toThrow(/contiguous/);
	});

	it('accepts CIDR, address + mask, and a separate mask that wins', () => {
		expect(parseInput('10.1.2.3/16')).toEqual({ ip: parseIp('10.1.2.3'), prefix: 16 });
		expect(parseInput('10.1.2.3 255.255.255.0')).toEqual({ ip: parseIp('10.1.2.3'), prefix: 24 });
		expect(parseInput('10.1.2.3/16', '/20')).toEqual({ ip: parseIp('10.1.2.3'), prefix: 20 });
		expect(() => parseInput('10.1.2.3')).toThrow(/Add a prefix length/);
		expect(() => parseInput('')).toThrow(/Enter an IPv4 address/);
	});

	it('calculates a /24', () => {
		expect(value('192.168.1.10/24', 'Network address')).toBe('192.168.1.0');
		expect(value('192.168.1.10/24', 'Broadcast address')).toBe('192.168.1.255');
		expect(value('192.168.1.10/24', 'First usable host')).toBe('192.168.1.1');
		expect(value('192.168.1.10/24', 'Last usable host')).toBe('192.168.1.254');
		expect(value('192.168.1.10/24', 'Usable hosts')).toBe('254');
		expect(value('192.168.1.10/24', 'Wildcard mask')).toBe('0.0.0.255');
		expect(value('192.168.1.10/24', 'IP (hex)')).toBe('0xC0A8010A');
		expect(value('192.168.1.10/24', 'Reverse DNS (PTR)')).toBe('10.1.168.192.in-addr.arpa');
		expect(value('192.168.1.10/24', 'Address type')).toBe('Private (RFC 1918)');
	});

	it('handles /31, /32 and /0', () => {
		expect(calculate(parseIp('10.0.0.1'), 31)).toMatchObject({ usable: 2, first: parseIp('10.0.0.0') });
		expect(value('10.0.0.1/31', 'Broadcast address')).toMatch(/point-to-point/);
		expect(calculate(parseIp('10.0.0.1'), 32)).toMatchObject({ usable: 1, total: 1 });
		expect(value('1.2.3.4/0', 'Total addresses')).toBe('4,294,967,296');
		expect(value('1.2.3.4/0', 'Network address')).toBe('0.0.0.0');
	});

	it('classifies special ranges', () => {
		expect(addressType(parseIp('8.8.8.8'))).toBe('Public');
		expect(addressType(parseIp('172.31.255.1'))).toBe('Private (RFC 1918)');
		expect(addressType(parseIp('172.32.0.1'))).toBe('Public');
		expect(addressType(parseIp('100.100.0.1'))).toMatch(/Carrier-grade NAT/);
		expect(addressType(parseIp('127.0.0.1'))).toBe('Loopback');
	});

	it('renders binary split at the prefix', () => {
		expect(toBinary(parseIp('255.255.255.0'), 24)).toEqual(['11111111.11111111.11111111', '.00000000']);
		expect(toBinary(parseIp('255.255.240.0'), 20)).toEqual(['11111111.11111111.1111', '0000.00000000']);
	});

	it('splits a network into smaller subnets', () => {
		const result = split(parseIp('192.168.0.0'), 24, 26);
		expect(result.count).toBe(4);
		expect(result.rows[1]).toEqual({
			cidr: '192.168.0.64/26',
			range: '192.168.0.65 – 192.168.0.126',
			broadcast: '192.168.0.127',
		});
		expect(split(parseIp('10.0.0.0'), 8, 32).rows).toHaveLength(256);
		expect(split(parseIp('10.0.0.0'), 30, 32).rows[0]).toEqual({
			cidr: '10.0.0.0/32',
			range: '10.0.0.0',
			broadcast: '—',
		});
		expect(() => split(0, 24, 24)).toThrow(/between \/25 and \/32/);
	});
});
