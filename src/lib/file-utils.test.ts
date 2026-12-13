import { describe, expect, it } from 'vitest';
import { formatBytes, sizeChange, splitName, uniqueNames, withExtension, withSuffix } from './file-utils';

describe('formatBytes', () => {
	it('picks a sensible unit', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(1023)).toBe('1023 B');
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(formatBytes(20 * 1024)).toBe('20 KB');
		expect(formatBytes(3.25 * 1024 * 1024)).toBe('3.3 MB');
		expect(formatBytes(-1)).toBe('—');
	});
});

describe('sizeChange', () => {
	it('formats signed percentages', () => {
		expect(sizeChange(1000, 580)).toBe('−42%');
		expect(sizeChange(1000, 1030)).toBe('+3%');
		expect(sizeChange(1000, 1001)).toBe('±0%');
		expect(sizeChange(0, 10)).toBe('');
	});
});

describe('file names', () => {
	it('splits base and extension', () => {
		expect(splitName('photo.final.JPG')).toEqual(['photo.final', 'JPG']);
		expect(splitName('README')).toEqual(['README', '']);
		expect(splitName('.env')).toEqual(['.env', '']);
		expect(splitName('trailing.')).toEqual(['trailing.', '']);
	});

	it('replaces extensions and adds suffixes', () => {
		expect(withExtension('a.png', 'webp')).toBe('a.webp');
		expect(withExtension('noext', 'pdf')).toBe('noext.pdf');
		expect(withSuffix('report.pdf', '-p1')).toBe('report-p1.pdf');
		expect(withSuffix('report', '-p1')).toBe('report-p1');
	});

	it('de-duplicates names case-insensitively, keeping order', () => {
		expect(uniqueNames(['a.jpg', 'a.jpg', 'A.jpg', 'b'])).toEqual(['a.jpg', 'a (2).jpg', 'A (3).jpg', 'b']);
		expect(uniqueNames(['x', 'x'])).toEqual(['x', 'x (2)']);
	});
});
