import { describe, expect, it } from 'vitest';
import { buildChains, chainProblems, firstToExpire, keyStrength, role, weakSignature } from './chain';
import { ED25519_CERT, RSA_PSS_CERT, SAMPLE_CHAIN } from './fixtures';
import { decode, KEY_ALGORITHMS, type Certificate, type PublicKeyInfo } from './logic';

const [leaf, intermediate, root] = decode(SAMPLE_CHAIN).items as [Certificate, Certificate, Certificate];
const other = decode(ED25519_CERT).items[0] as Certificate;
const NOW = Date.parse('2026-12-21T00:00:00Z');
const key = (oid: string, bits?: number, curve?: string): PublicKeyInfo => ({
	oid,
	bits,
	curve,
	algorithm: '',
	description: '',
	spki: new Uint8Array(),
});

describe('buildChains', () => {
	it('orders a chain from server to root, whatever order it came in', () => {
		for (const input of [
			[leaf, intermediate, root],
			[root, leaf, intermediate],
			[root, intermediate, leaf, leaf],
		]) {
			expect(buildChains(input)).toEqual([{ certificates: [leaf, intermediate, root], complete: true }]);
		}
	});

	it('reports missing issuers and keeps unrelated certificates apart', () => {
		expect(buildChains([leaf, intermediate])).toEqual([
			{ certificates: [leaf, intermediate], complete: false },
		]);
		expect(buildChains([leaf, other, root]).map((c) => [c.certificates.length, c.complete])).toEqual([
			[1, false],
			[1, true],
			[1, true],
		]);
	});

	it('names each role', () => {
		expect([leaf, intermediate, root].map(role)).toEqual(['Certificate', 'Intermediate CA', 'Root CA']);
	});
});

describe('chainProblems', () => {
	const problems = (input: Certificate[], now = NOW) =>
		chainProblems(buildChains(input)[0]!, input, now).join(' ');

	it('finds nothing wrong with a good chain', () => {
		expect(problems([leaf, intermediate, root])).toBe('');
		expect(problems([leaf, intermediate])).toBe('');
	});

	it('explains order, missing intermediates and expiry', () => {
		expect(problems([root, intermediate, leaf])).toMatch(/out of order/);
		expect(problems([leaf])).toMatch(/intermediate certificate is missing/);
		expect(problems([leaf, intermediate, root], Date.parse('2200-01-01'))).toMatch(/#1 has expired/);
		expect(problems([leaf, intermediate, root], Date.parse('2020-01-01'))).toMatch(/not valid yet/);
	});

	it('checks CA flags, path lengths, and issuers that expire early', () => {
		const notCa = {
			...intermediate,
			extensions: { ...intermediate.extensions, basicConstraints: undefined },
		};
		expect(problems([leaf, notCa, root])).toMatch(/#2 issued #1 but is not marked as a CA/);
		const tight = {
			...root,
			extensions: { ...root.extensions, basicConstraints: { ca: true, pathLength: 0 } },
		};
		expect(problems([leaf, intermediate, tight])).toMatch(/#3 allows 0 CAs below it, but there is 1/);
		const brief = { ...intermediate, notAfter: new Date(NOW + 1e9) };
		expect(problems([leaf, brief, root])).toMatch(/#2 expires before #1/);
		expect(firstToExpire(buildChains([leaf, brief, root])[0]!)).toBe(brief);
	});

	it('flags signatures that can be forged, except on roots', () => {
		const sha1 = { ...leaf, signatureAlgorithm: 'SHA-1 with RSA (weak)' };
		expect(problems([sha1, intermediate, root])).toMatch(/signed with SHA-1 with RSA, which can be forged/);
		expect(weakSignature({ ...root, signatureAlgorithm: 'SHA-1 with RSA (weak)' })).toBe(false);
	});
});

describe('keyStrength', () => {
	it('rates keys', () => {
		const rate = (...args: Parameters<typeof key>) => keyStrength(key(...args)).rating;
		expect(rate(KEY_ALGORITHMS.RSA, 1024)).toBe('weak');
		expect(rate(KEY_ALGORITHMS.RSA, 2048)).toBe('fine');
		expect(rate(KEY_ALGORITHMS.RSA, 4096)).toBe('strong');
		expect(rate(KEY_ALGORITHMS.EC, 192, 'P-192')).toBe('weak');
		expect(rate(KEY_ALGORITHMS.EC, 256, 'P-256')).toBe('strong');
		expect(rate(KEY_ALGORITHMS.EC)).toBe('unknown');
		expect(rate(KEY_ALGORITHMS.DSA, 2048)).toBe('weak');
		expect(rate('1.2.3')).toBe('unknown');
		expect(keyStrength(key(KEY_ALGORITHMS.EC, 521, 'P-521')).text).toContain('256-bit');
		expect(keyStrength(key(KEY_ALGORITHMS.EC, 256, 'secp256k1')).text).toContain('Browsers do not support');
		expect(keyStrength(other.publicKey).rating).toBe('strong');
		expect(keyStrength((decode(RSA_PSS_CERT).items[0] as Certificate).publicKey).rating).toBe('strong');
	});
});
