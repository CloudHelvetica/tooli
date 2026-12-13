import { describe, expect, it } from 'vitest';
import { moveItem } from './file-list';

describe('moveItem', () => {
	const items = ['a', 'b', 'c', 'd'];

	it('moves items up and down', () => {
		expect(moveItem(items, 2, 1)).toEqual(['a', 'c', 'b', 'd']);
		expect(moveItem(items, 0, 3)).toEqual(['b', 'c', 'd', 'a']);
	});

	it('clamps the destination and ignores bad sources', () => {
		expect(moveItem(items, 1, 99)).toEqual(['a', 'c', 'd', 'b']);
		expect(moveItem(items, 1, -5)).toEqual(['b', 'a', 'c', 'd']);
		expect(moveItem(items, 9, 0)).toEqual(items);
	});

	it('does not change the original', () => {
		moveItem(items, 0, 2);
		expect(items).toEqual(['a', 'b', 'c', 'd']);
	});
});
