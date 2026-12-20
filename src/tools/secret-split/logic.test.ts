import { describe, expect, it } from 'vitest';
import { collect, combineShares, findShares, splitSecret } from './logic';

describe('splitSecret', () => {
	it('makes numbered shares of one set', async () => {
		const shares = await splitSecret('correct horse battery staple', 5, 3);
		expect(shares).toHaveLength(5);
		expect(shares.map((s) => s.number)).toEqual([1, 2, 3, 4, 5]);
		expect(new Set(shares.map((s) => s.setId)).size).toBe(1);
		for (const s of shares) expect(s.text).toMatch(/^TSS1-3-[0-9a-f]{8}-\d-[A-Za-z0-9_-]+$/);
	});

	it('rejects bad settings with readable errors', async () => {
		await expect(splitSecret('', 3, 2)).rejects.toThrow(/Enter the secret/);
		await expect(splitSecret('x', 1, 2)).rejects.toThrow(/between 2 and 50/);
		await expect(splitSecret('x', 3, 1)).rejects.toThrow(/At least 2/);
		await expect(splitSecret('x', 3, 4)).rejects.toThrow(/only 3/);
		await expect(splitSecret('x'.repeat(3000), 3, 2)).rejects.toThrow(/3000 bytes/);
	});
});

describe('combineShares', () => {
	it('rebuilds from any threshold-sized subset, in any order, with Unicode', async () => {
		const secret = 'Seed: über ☃ 🔑 — line two\nend';
		const shares = await splitSecret(secret, 5, 3);
		for (const pick of [
			[0, 1, 2],
			[4, 2, 0],
			[1, 3, 4],
			[0, 1, 2, 3, 4],
		]) {
			expect(await combineShares(pick.map((i) => shares[i]!))).toBe(secret);
		}
	});

	it('says how many more shares are needed', async () => {
		const shares = await splitSecret('abc', 5, 3);
		await expect(combineShares(shares.slice(0, 2))).rejects.toThrow(/1 more share needed: any 3/);
		await expect(combineShares([shares[0]!, shares[0]!])).rejects.toThrow(/2 more shares/);
		await expect(combineShares([])).rejects.toThrow(/Paste or scan/);
	});

	it('catches a mistyped share instead of returning garbage', async () => {
		const shares = await splitSecret('the vault code is 4711', 3, 2);
		const bad = shares[1]!.text.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
		const [typo] = findShares(bad);
		await expect(combineShares([shares[0]!, typo!])).rejects.toThrow(/don’t fit together/);
	});

	it('ignores shares from another split', async () => {
		const one = await splitSecret('one', 3, 2);
		const two = await splitSecret('two', 3, 2);
		const progress = collect([one[0]!, two[1]!, one[0]!]);
		expect(progress?.shares).toHaveLength(1);
		expect(progress?.otherSets).toBe(1);
		expect(progress?.duplicates).toBe(1);
		expect(await combineShares([one[0]!, two[1]!, one[2]!])).toBe('one');
	});
});

describe('findShares', () => {
	it('finds shares in pasted text, scanned links or a downloaded file', async () => {
		const shares = await splitSecret('hello', 3, 2);
		const text = `My shares:\n• ${shares[0]!.text}\n\nhttps://tooli.tools/secret-split#${shares[2]!.text}\n`;
		const found = findShares(text);
		expect(found.map((s) => s.number)).toEqual([1, 3]);
		expect(await combineShares(found)).toBe('hello');
		expect(findShares('nothing here')).toEqual([]);
	});
});
