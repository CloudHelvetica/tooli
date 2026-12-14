import { describe, expect, it } from 'vitest';
import { accepts, extensionOf, manifestAccept, toolsFor, typeOf } from './accepts';

describe('extensionOf', () => {
	it('returns the lower-case extension', () => {
		expect(extensionOf('Photo.JPG')).toBe('jpg');
		expect(extensionOf('archive.tar.gz')).toBe('gz');
		expect(extensionOf('.env')).toBe('env');
	});

	it('returns an empty string without one', () => {
		expect(extensionOf('README')).toBe('');
		expect(extensionOf('folder.v2/README')).toBe('');
	});
});

describe('typeOf', () => {
	it('prefers the browser type', () => {
		expect(typeOf({ name: 'x.bin', type: 'application/pdf' })).toBe('application/pdf');
	});

	it('guesses from the extension when the type is empty', () => {
		expect(typeOf({ name: 'IMG_0001.HEIC', type: '' })).toBe('image/heic');
		expect(typeOf({ name: 'mystery', type: '' })).toBe('');
		expect(typeOf({ name: 'Holiday.MKV', type: '' })).toBe('video/x-matroska');
	});
});

describe('accepts', () => {
	const pdf = { name: 'report.pdf', type: 'application/pdf' };
	const heic = { name: 'IMG_0001.heic', type: '' };

	it('matches exact types, wildcards and extensions', () => {
		expect(accepts(['application/pdf'], pdf)).toBe(true);
		expect(accepts(['.pdf'], { name: 'REPORT.PDF', type: '' })).toBe(true);
		expect(accepts(['image/*'], heic)).toBe(true);
		expect(accepts(['image/jpeg', 'image/png'], heic)).toBe(false);
		expect(accepts(['*/*'], { name: 'anything', type: '' })).toBe(true);
	});

	it('does not treat a bare dot as matching files without an extension', () => {
		expect(accepts(['.'], { name: 'README', type: '' })).toBe(false);
	});
});

describe('toolsFor', () => {
	const tools = [
		{ slug: 'file-type', accepts: ['*/*'] },
		{ slug: 'pdf-merge', accepts: ['application/pdf', '.pdf'] },
		{ slug: 'image-convert', accepts: ['image/*'] },
		{ slug: 'json' },
	];

	it('puts specific tools before catch-alls', () => {
		const result = toolsFor(tools, [{ name: 'a.pdf', type: 'application/pdf' }]);
		expect(result.all.map((t) => t.slug)).toEqual(['pdf-merge', 'file-type']);
		expect(result.some).toEqual([]);
	});

	it('separates tools that open only some of the files', () => {
		const result = toolsFor(tools, [
			{ name: 'a.pdf', type: 'application/pdf' },
			{ name: 'b.png', type: 'image/png' },
		]);
		expect(result.all.map((t) => t.slug)).toEqual(['file-type']);
		expect(result.some.map((t) => t.slug)).toEqual(['pdf-merge', 'image-convert']);
	});

	it('returns nothing for no files', () => {
		expect(toolsFor(tools, [])).toEqual({ all: [], some: [] });
	});
});

describe('manifestAccept', () => {
	it('expands types into extensions and leaves out catch-alls', () => {
		const map = manifestAccept([['application/pdf', '.pdf'], ['image/*'], ['*/*'], ['.pem', '.env']]);
		expect(map['application/pdf']).toEqual(['.pdf']);
		expect(map['image/jpeg']).toEqual(['.jpeg', '.jpg']);
		expect(map['image/heic']).toEqual(['.heic']);
		expect(map['application/x-pem-file']).toEqual(['.pem']);
		expect(map['application/octet-stream']).toBeUndefined();
		expect(Object.values(map).flat()).not.toContain('.svg');
	});

	it('expands video and audio wildcards', () => {
		const map = manifestAccept([['video/*', '.mkv'], ['audio/*']]);
		expect(map['video/mp4']).toEqual(['.m4v', '.mp4']);
		expect(map['video/x-matroska']).toEqual(['.mkv']);
		expect(map['audio/ogg']).toEqual(['.oga', '.ogg', '.opus']);
		expect(map['image/png']).toBeUndefined();
	});
});
