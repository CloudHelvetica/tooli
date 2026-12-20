import { describe, expect, it } from 'vitest';
import { isTransient, megabytes, packStatus, retryDelay, startsSelected } from './offline';
import { assetKey, packFor, type Pack } from './offline-packs';

const pack: Pack = {
	id: 'ocr',
	label: 'OCR',
	detail: '',
	bytes: 300,
	files: [
		['vendor/tesseract/a.wasm', 100, 'aaa'],
		['vendor/tesseract/b.wasm', 200, 'bbb'],
	],
};

describe('packFor', () => {
	it('groups files by prefix, with a catch-all', () => {
		expect(packFor('vendor/pdfjs/cmaps/x.bcmap').id).toBe('pdf');
		expect(packFor('vendor/typst/fonts/a.otf').id).toBe('documents');
		expect(packFor('vendor/linux-packages/gcc.apk').id).toBe('linux');
		expect(packFor('vendor/linux/bzImage').id).toBe('linux');
		expect(packFor('_astro/heic-to.js').id).toBe('libraries');
		expect(packFor('vendor/new-thing/x').id).toBe('other');
	});
});

describe('packStatus', () => {
	it('counts files cached under their current hash only', () => {
		const cached = new Set([
			new URL(assetKey('/base/', 'vendor/tesseract/a.wasm', 'aaa'), 'https://x.test').href,
			new URL(assetKey('/base/', 'vendor/tesseract/b.wasm', 'old'), 'https://x.test').href,
		]);
		const status = packStatus(pack, cached, 'https://x.test', '/base/');
		expect(status.savedBytes).toBe(100);
		expect(status.missing.map(([path]) => path)).toEqual(['vendor/tesseract/b.wasm']);
	});
});

describe('startsSelected', () => {
	it('leaves huge packs out unless already started', () => {
		const huge = { ...pack, bytes: 500 * 1024 * 1024 };
		expect(startsSelected(pack, { savedBytes: 0, missing: [] })).toBe(true);
		expect(startsSelected(huge, { savedBytes: 0, missing: [] })).toBe(false);
		expect(startsSelected(huge, { savedBytes: 1, missing: [] })).toBe(true);
	});
});

describe('megabytes', () => {
	it('rounds to whole megabytes', () => {
		expect(megabytes(1000)).toBe('less than 1 MB');
		expect(megabytes(12.4 * 1024 * 1024)).toBe('12 MB');
		expect(megabytes(1300 * 1024 * 1024)).toBe('1,300 MB');
	});
});

describe('retries', () => {
	it('retries rate limits and server errors only', () => {
		expect(isTransient(503)).toBe(true);
		expect(isTransient(429)).toBe(true);
		expect(isTransient(404)).toBe(false);
	});
	it('backs off, or follows Retry-After', () => {
		expect([1, 2, 3, 4].map((n) => retryDelay(n))).toEqual([1000, 2000, 4000, 8000]);
		expect(retryDelay(9)).toBe(30000);
		expect(retryDelay(1, '5')).toBe(5000);
		expect(retryDelay(1, '600')).toBe(60000);
		expect(retryDelay(2, 'soon')).toBe(2000);
	});
});
