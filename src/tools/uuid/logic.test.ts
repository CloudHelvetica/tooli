import { describe, expect, it } from 'vitest';
import { generateIds, nanoId, ulid, uuidV4, uuidV7, type RandomBytes } from './logic';

/** Deterministic byte stream (mulberry32). */
function seeded(seed: number): RandomBytes {
	let a = seed;
	return (length) => {
		const out = new Uint8Array(length);
		for (let i = 0; i < length; i++) {
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			out[i] = ((t ^ (t >>> 14)) >>> 0) & 0xff;
		}
		return out;
	};
}
const fill =
	(value: number): RandomBytes =>
	(length) =>
		new Uint8Array(length).fill(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{12}$/;
const TS = Date.UTC(2026, 0, 2, 3, 4, 5, 678);

describe('uuid', () => {
	it('sets v4 version and variant bits whatever the random bytes are', () => {
		expect(uuidV4(fill(0xff))).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
		expect(uuidV4(fill(0x00))).toBe('00000000-0000-4000-8000-000000000000');
		for (const id of generateIds({ type: 'uuid-v4', count: 20 })) {
			const match = UUID.exec(id);
			expect(match?.[1]).toBe('4');
			expect('89ab').toContain(match?.[2]);
		}
	});

	it('builds v7 from the timestamp with correct version and variant', () => {
		expect(uuidV7(0x0123456789ab, fill(0xff))).toBe('01234567-89ab-7fff-bfff-ffffffffffff');
		expect(uuidV7(0, fill(0x00), 0xabc)).toBe('00000000-0000-7abc-8000-000000000000');
		const id = uuidV7(TS, seeded(1));
		expect(parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toBe(TS);
		expect(UUID.exec(id)?.[1]).toBe('7');
	});

	it('orders v7 ids by time and within a batch', () => {
		expect(uuidV7(TS, fill(0xff)) < uuidV7(TS + 1, fill(0x00))).toBe(true);
		const batch = generateIds({ type: 'uuid-v7', count: 100, timestamp: TS, random: seeded(7) });
		expect(new Set(batch).size).toBe(100);
		expect([...batch].sort()).toEqual(batch);
		// Worst-case counter seed must not overflow into the version nibble.
		const worst = generateIds({ type: 'uuid-v7', count: 100, timestamp: TS, random: fill(0xff) });
		expect([...worst].sort()).toEqual(worst);
		expect(worst.every((id) => UUID.exec(id)?.[1] === '7')).toBe(true);
	});

	it('encodes ULIDs as 26 Crockford chars that sort by time', () => {
		expect(ulid(0, fill(0x00))).toBe('0'.repeat(26));
		expect(ulid(2 ** 48 - 1, fill(0xff))).toBe('7ZZZZZZZZZZZZZZZZZZZZZZZZZ');
		expect(ulid(1469918176385, seeded(3))).toMatch(/^01ARYZ6S41[0-9A-HJKMNP-TV-Z]{16}$/);
		expect(ulid(TS, fill(0xff)) < ulid(TS + 1, fill(0x00))).toBe(true);
		const batch = generateIds({ type: 'ulid', count: 100, timestamp: TS, random: fill(0xff) });
		expect(new Set(batch).size).toBe(100);
		expect([...batch].sort()).toEqual(batch);
		expect(new Set(batch.map((id) => id.slice(0, 10))).size).toBe(1);
	});

	it('generates 21-char URL-safe Nano IDs', () => {
		expect(nanoId(seeded(5))).toMatch(/^[A-Za-z0-9_-]{21}$/);
		expect(nanoId(seeded(5))).toBe(nanoId(seeded(5)));
		expect(new Set(generateIds({ type: 'nanoid', count: 50 })).size).toBe(50);
	});

	it('applies uppercase and no-hyphen options to UUIDs', () => {
		const [id] = generateIds({ type: 'uuid-v4', random: fill(0xab), uppercase: true, noHyphens: true });
		expect(id).toBe('ABABABABABAB4BABABABABABABABABAB');
		const [nano] = generateIds({ type: 'nanoid', random: seeded(5), uppercase: true, noHyphens: true });
		expect(nano).toBe(nanoId(seeded(5)));
	});

	it('rejects bad counts, timestamps and types', () => {
		expect(() => generateIds({ type: 'uuid-v4', count: 0 })).toThrow(/between 1 and 100/);
		expect(() => generateIds({ type: 'uuid-v4', count: 101 })).toThrow(/between 1 and 100/);
		expect(() => generateIds({ type: 'ulid', count: 2.5 })).toThrow(/between 1 and 100/);
		expect(() => uuidV7(-1)).toThrow(/Timestamp/);
		expect(() => ulid(2 ** 48)).toThrow(/Timestamp/);
		expect(() => generateIds({ type: 'guid' as never })).toThrow(/Unknown id type/);
	});
});
