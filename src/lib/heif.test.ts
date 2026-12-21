import { describe, expect, it } from 'vitest';
import { blankHeifMetadata, isHeic, photoDetails, readHeif, withPrimaryItem } from './heif';
import { auxC, box, buildHeif, irot, ispe, u32 } from './testing/heif';
import { buildTiff } from './testing/images';
import { concatBytes } from './zip';

/** A real 400 × 300 HEIC from libheif 1.23 (via pillow-heif), with GPS, camera and date in its EXIF. */
const REAL_HEIC = Uint8Array.from(
	atob(
		'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAZhtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABvAABAAAAAAAABY0AAgAAAAAHSQABAAAAAAAAANYAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAAA5waXRtAAAAAAABAAAA12lwcnAAAAC4aXBjbwAAAHlodmNDAQNwAAAAkAAAAAAAPPAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAPLoCQGEAAQAsQgEBA3AAAAMAkAAAAwAAAwA8oAyIBMfeW6kkprm4CGgwIAAAAwMgAAADACFiAAEAB0QBwXKwYkAAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAABkAAAASwAAAAQcGl4aQAAAAADCAgIAAAAF2lwbWEAAAAAAAAAAQABBIECAwQAAAAaaXJlZgAAAAAAAAAOY2RzYwACAAEAAQAABmttZGF0AAAFiSgBrwTyif3fugFY7Y6VV+Mlv6T/5HmwX/9I7EuOKYIQAdov9W/UePmMfPBdB4Pg/W9eFWsbMVrf6noche2QTArFH//t4kJPLe58YXE/Qn278ddv/z6C6XQ72kRlqbov3APbpzg1HRY2IrUMxVn32kfmEw8jg8pfg94Q7jC4gK0F8DjkLrj4Um+o2FkRlhidHEoFUJzbRBVQYQ4N4Z/FqxtSTdC89mJyzkyNGCOGwFDlirBH52HfVkeOnX3ARmLv6aSKje32UwA6xTvjP2HGC2biSr7mHizAZE1syRe8OaICbDdOj6jtsaPH5Nx4RnMjstuip2fQH9XtarYcavSc0o0Tkl4jlEh8XPGN77y//GgwOCPwBxIAa7oNLjKLwBBJ9YGAL4Lhis/0Vb3tdab6J87N8YwZCVySl0d7dJC/lgERj+lr36Y/Eu0GN03K6rbi78JOIZy/GzxK/CliFPopVLkYjTexp86lQEPuDygV7US/SYpOzuQ1WGBIj/nIsPNBy+c6lvNpGRmdQrIZVh57AnNfTpVkiORaa4gfMIeu/zDJqnGCQqtuwe+e2i845xVfco+UI469nySn1vy3QwI0X2Z6dAQNsK8WCvhKufgXI1fk/yDEbJn9nrJALLhDV2t1hGP4X1yRlB9wm0IU58mDBVnhNItp8Pi6XzMbK9fNatGQAICAEeAISKQeIBLGACZftyqfMsOPtWdU6aD7k0Tyqx1QB3pydxlkEou+V0Fb59w8p0VfdU9H+JvH9cPR1bjTVebLqLalTnmx/6m4jPwvlStUJr5RlHWKZWEzDFwqYCK5EhS4tnJWipZSK9sgOGpehwZR7tXFnhOlcr2XJE3LjH3N3UEuFQPobHxUxA4ic0vx63J6PC0YUDUdfYqW2yo58NRN9K3O6WM+YkukEERnusvyPcHfkPWJcC4HUhfJE3Ul+OMxHcnUk1WDLlqaHfubMpGVRFt0lS4D+ZegL0CRAqSxZqTLhLMdfyUnGS+mN9lUrMomprLLBn4q+9xW89BQqVfeBJfYb4q6C7Ltsn5AzldqHFkwMC7Ars3gZlP1fUsUdZkDc/1SOwHAEClLzV/7Ba+Mmy1zXowq1UA5dcsd9ALVCdr+PvGI/AgpZKbO90hJ01Zu8X04MqXl/iO3blPRPc8XEk/GHBXB8cp5oV0L8GQkJ3eRU3YXSA3ip7gALkAAAAMAABxQAAAip2pBpgPE7ess4uKvGJN3aA+5Lo+MTmDXhymSyWq7L6aVmlgkYq+xQ7imo4gu1Cs2S1WCbtM0rUdkTyEYXdvPNL6YdPc/XOgtNI4/9TugwuJM9c7hfAJav6SXLXUNklxqeSbqfBUmp9Mrl5OlXrw4Cm74tZPEhnafg1A2k4sdZW+2jDBrDikABQ8rEfDTen4rl9ncAIAu5w0ygx6syTZ9TFg0zRh1j9HIF5tCDU7ChDGd8koAAKNLJWRDrTJLx9/Ky4xtWOE6JcS+A/Fa+h2NwA4idiDw/JD7est6G4ujR0uUCG5HmFv2c9akw/4gNhNC/j4Fu7fHonzyOrJ8HC7WU5Gj2eXy6JBOuN+7S/PxAXcUUKcISj0kQl7z5EphMTpBkYlBwrneRZ0wdKSnhsevFcOphm5wVcprALBkM7IX6tHTSA8v4YrY7oFc5MF7x71kImQOBS6ehMygE6+Ebk7OtmZVg6ai7qAf1+/tVeSRS1sgKsZCsY7wmnzIKqgBs64bbxKRa45f1Vb5cjDbZ4qma3Ogal7aF4+JIgp29ibm91sJGpEMwY4gbXEmDlY+qINmlPtwT0gA7kttAAQE6AywAAADAAADAAADAAADAPaAGb0AAAMAAAMAAAMAAAMAAAMAAAMCNgAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAuIAAAAAGRXhpZgAATU0AKgAAAAgABAEPAAIAAAAGAAAAPgEQAAIAAAAOAAAARAEyAAIAAAAUAAAAUoglAAQAAAABAAAAZgAAAABBcHBsZQBpUGhvbmUgMTUgUHJvADIwMjY6MDc6MTQgMTA6MjI6MzMAAAQAAQACAAAAAk4AAAAAAgAFAAAAAwAAAJwAAwACAAAAAkUAAAAABAAFAAAAAwAAALQAAAAAAAAALwAAAAEAAAAWAAAAAQAAAD0AAAACAAAACAAAAAEAAAAgAAAAAQAAACkAAAAE',
	),
	(c) => c.charCodeAt(0),
);

const gpsTiff = buildTiff({
	image: [
		{ tag: 0x010f, type: 'ascii', value: 'Apple' },
		{ tag: 0x0110, type: 'ascii', value: 'iPhone 15 Pro' },
	],
	exif: [{ tag: 0x9003, type: 'ascii', value: '2026:07:14 10:22:33' }],
	gps: [
		{ tag: 1, type: 'ascii', value: 'S' },
		{ tag: 2, type: 'rational', value: [33, 1, 51, 1, 3540, 100] },
		{ tag: 3, type: 'ascii', value: 'W' },
		{ tag: 4, type: 'rational', value: [151, 1, 12, 1, 3000, 100] },
	],
});

describe('isHeic', () => {
	const ftyp = (...brands: string[]) => buildHeif({ brands, items: [] });

	it('recognises HEVC brands, as major or compatible brand', () => {
		expect(isHeic(ftyp('heic', 'mif1', 'heic'))).toBe(true);
		expect(isHeic(ftyp('mif1', 'heic'))).toBe(true);
		expect(isHeic(ftyp('heix'))).toBe(true);
		expect(isHeic(ftyp('msf1', 'hevc'))).toBe(true);
	});

	it('treats generic HEIF brands as HEIC unless AVIF is listed', () => {
		expect(isHeic(ftyp('mif1', 'miaf'))).toBe(true);
		expect(isHeic(ftyp('avif', 'mif1', 'miaf'))).toBe(false);
		expect(isHeic(ftyp('mif1', 'avif'))).toBe(false);
	});

	it('rejects other files', () => {
		expect(isHeic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
		expect(isHeic(new Uint8Array(0))).toBe(false);
		expect(isHeic(box('ftyp', new TextEncoder().encode('isom'), u32(0)))).toBe(false); // MP4
	});
});

describe('readHeif', () => {
	it('reads a real HEIC: one image, its size and its EXIF', () => {
		const info = readHeif(REAL_HEIC);
		expect(info.brand).toBe('heic');
		expect(info.images).toEqual([{ id: 1, type: 'hvc1', primary: true, width: 400, height: 300 }]);
		expect(info.exif).toBeDefined();
		const details = photoDetails(info.exif);
		expect(details.camera).toBe('Apple iPhone 15 Pro');
		expect(details.date).toBe('2026:07:14 10:22:33');
		expect(details.location!.latitude).toBeCloseTo(47.375139, 5);
		expect(details.location!.longitude).toBeCloseTo(8.536181, 5);
	});

	it('lists top-level images only: not thumbnails, depth maps or grid tiles', () => {
		const info = readHeif(
			buildHeif({
				primary: 10,
				items: [
					{ id: 1, type: 'hvc1', hidden: true },
					{ id: 2, type: 'hvc1', hidden: true },
					{ id: 10, type: 'grid', props: [ispe(4032, 3024), irot(3)] },
					{ id: 11, type: 'hvc1', props: [ispe(320, 240)] },
					{ id: 12, type: 'hvc1', props: [auxC('urn:com:apple:photo:2020:aux:hdrgainmap')] },
					{ id: 13, type: 'hvc1', props: [auxC('urn:mpeg:hevc:2015:auxid:2')] },
					{ id: 20, type: 'hvc1', props: [ispe(1000, 800)] },
					{ id: 30, type: 'Exif', hidden: true, data: concatBytes([u32(0), gpsTiff]) },
				],
				refs: [
					{ type: 'dimg', from: 10, to: [1, 2] },
					{ type: 'thmb', from: 11, to: [10] },
					{ type: 'auxl', from: 12, to: [10] },
					{ type: 'auxl', from: 13, to: [10] },
					{ type: 'cdsc', from: 30, to: [10] },
				],
			}),
		);
		expect(info.primaryId).toBe(10);
		// irot by 270° swaps the displayed size.
		expect(info.images).toEqual([
			{ id: 10, type: 'grid', primary: true, width: 3024, height: 4032 },
			{ id: 20, type: 'hvc1', primary: false, width: 1000, height: 800 },
		]);
		expect(info.thumbnails).toBe(1);
		expect(info.auxiliary).toEqual(['urn:com:apple:photo:2020:aux:hdrgainmap', 'urn:mpeg:hevc:2015:auxid:2']);
		const details = photoDetails(info.exif);
		expect(details.location!.latitude).toBeCloseTo(-33.8598, 4);
		expect(details.location!.longitude).toBeCloseTo(-151.2083, 4);
	});

	it('reads item data from idat, 16-bit property indices and an "Exif\\0\\0" prefix', () => {
		const exif = concatBytes([u32(6), new TextEncoder().encode('Exif\0\0'), gpsTiff]);
		const info = readHeif(
			buildHeif({
				idat: true,
				largeIpma: true,
				pitmVersion: 1,
				items: [
					{ id: 1, type: 'hvc1', props: [ispe(64, 48)] },
					{ id: 2, type: 'Exif', data: exif },
					{ id: 3, type: 'mime', contentType: 'application/rdf+xml' },
				],
				refs: [{ type: 'cdsc', from: 2, to: [1] }],
			}),
		);
		expect(info.images).toEqual([{ id: 1, type: 'hvc1', primary: true, width: 64, height: 48 }]);
		expect(photoDetails(info.exif).camera).toBe('Apple iPhone 15 Pro');
		expect(info.xmp).toBe(true);
	});

	it('falls back to the first image when the primary item is missing', () => {
		const info = readHeif(buildHeif({ primary: 99, items: [{ id: 5, type: 'hvc1' }] }));
		expect(info.primaryId).toBe(5);
		expect(info.images[0]!.primary).toBe(true);
	});

	it('explains damaged and foreign files', () => {
		expect(() => readHeif(new Uint8Array([1, 2, 3]))).toThrow('Not a HEIC or HEIF file.');
		expect(() => readHeif(buildHeif({ items: [] }).subarray(0, 24))).toThrow(/damaged/);
		const broken = buildHeif({ items: [{ id: 1, type: 'Exif', data: new Uint8Array(40) }] });
		expect(() => readHeif(broken.subarray(0, broken.length - 20))).toThrow(/outside the file/);
	});
});

describe('withPrimaryItem', () => {
	it('points pitm at another image, in 16- and 32-bit form', () => {
		const items = [
			{ id: 1, type: 'hvc1' },
			{ id: 2, type: 'hvc1' },
		];
		for (const pitmVersion of [0, 1] as const) {
			const file = buildHeif({ items, pitmVersion });
			const changed = withPrimaryItem(file, 2);
			expect(readHeif(changed).primaryId).toBe(2);
			expect(readHeif(file).primaryId).toBe(1); // the original is untouched
			expect(changed.length).toBe(file.length);
		}
	});

	it('refuses ids a 16-bit pitm cannot hold', () => {
		expect(() => withPrimaryItem(buildHeif({ items: [{ id: 1, type: 'hvc1' }] }), 70_000)).toThrow();
	});
});

describe('photoDetails', () => {
	it('returns nothing for missing or unreadable EXIF', () => {
		expect(photoDetails(undefined)).toEqual({});
		expect(photoDetails(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toEqual({});
	});

	it('ignores a GPS block with no position', () => {
		const tiff = buildTiff({ image: [], gps: [{ tag: 0, type: 'byte', value: [2, 3, 0, 0] }] });
		expect(photoDetails(tiff).location).toBeUndefined();
	});
});

describe('blankHeifMetadata', () => {
	const count = (haystack: Uint8Array, needle: string) =>
		new TextDecoder('latin1').decode(haystack).split(needle).length - 1;

	it('blanks the EXIF of a real HEIC in place, leaving the image data alone', () => {
		const { bytes, info, removed } = blankHeifMetadata(REAL_HEIC);
		expect(removed.map((r) => r.label)).toEqual(['EXIF']);
		expect(photoDetails(info.exif).location).toBeDefined();
		expect(bytes.length).toBe(REAL_HEIC.length);
		const after = readHeif(bytes);
		expect(photoDetails(after.exif)).toEqual({});
		expect(after.images).toEqual(readHeif(REAL_HEIC).images);
		// Only bytes inside the EXIF item changed.
		const [{ start, end }] = info.metadata[0]!.ranges as [{ start: number; end: number }];
		bytes.forEach((byte, i) => {
			if (i < start || i >= end) expect(byte).toBe(REAL_HEIC[i]);
		});
		expect(blankHeifMetadata(bytes).bytes).toEqual(bytes);
	});

	it.each([true, false])('blanks XMP and EXIF items (idat: %s)', (idat) => {
		const xmp = new TextEncoder().encode('<x:xmpmeta>made by Ada Lovelace, in a garden</x:xmpmeta>');
		const file = buildHeif({
			idat,
			items: [
				{ id: 1, type: 'hvc1', props: [ispe(64, 48)] },
				{ id: 2, type: 'Exif', data: concatBytes([u32(0), gpsTiff]) },
				{ id: 3, type: 'mime', contentType: 'application/rdf+xml', data: xmp },
			],
		});
		const { bytes, removed } = blankHeifMetadata(file);
		expect(removed.map((r) => r.label)).toEqual(['EXIF', 'XMP']);
		expect(count(file, 'Ada') + count(file, 'iPhone')).toBe(2);
		expect(count(bytes, 'Ada') + count(bytes, 'iPhone')).toBe(0);
		expect(readHeif(bytes).images).toHaveLength(1);
	});

	it('cuts off vendor boxes at the end and frees those in the middle', () => {
		const secret = new TextEncoder().encode('secret clip');
		const file = buildHeif({ items: [{ id: 1, type: 'hvc1' }] });
		const end = blankHeifMetadata(concatBytes([file, box('uuid', secret), box('mpvd', secret)]));
		expect(end.bytes).toEqual(file);
		expect(end.removed).toHaveLength(2);
		const middle = blankHeifMetadata(concatBytes([file, box('uuid', secret), box('abcd', u32(1))]));
		expect(count(middle.bytes, 'secret')).toBe(0);
		expect(count(middle.bytes, 'free')).toBe(1);
		expect(readHeif(middle.bytes).images).toHaveLength(1);
		const trailing = blankHeifMetadata(concatBytes([file, secret]));
		expect(trailing.bytes).toEqual(file);
	});

	it('refuses files whose metadata it cannot reach, instead of calling them clean', () => {
		const movie = new TextEncoder().encode('....udta secret');
		expect(() => blankHeifMetadata(concatBytes([REAL_HEIC, box('moov', movie)]))).toThrow(/animation/);

		const file = buildHeif({
			idat: true,
			items: [
				{ id: 1, type: 'hvc1' },
				{ id: 2, type: 'Exif', data: concatBytes([u32(0), gpsTiff]) },
			],
		});
		// In the item location box, change item 2 from construction method 1 (idat) to 2 (another item).
		const iloc = new TextDecoder('latin1').decode(file).indexOf('iloc');
		const at = new TextDecoder('latin1').decode(file).indexOf('\0\x02\0\x01', iloc + 12);
		file[at + 3] = 2;
		expect(() => blankHeifMetadata(file)).toThrow(/can't remove/);
	});

	it('refuses a file that is cut short', () => {
		expect(() => blankHeifMetadata(REAL_HEIC.subarray(0, REAL_HEIC.length - 20))).toThrow(/damaged/);
	});
});
