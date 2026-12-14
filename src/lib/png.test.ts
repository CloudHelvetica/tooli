import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { encodePng, type RawImage } from './png';
import { crc32 } from './zip';

/**
 * Decode with libvips/libspng (an independent PNG reader) into 8-bit samples.
 * Sharp widens grey to RGB, so grey images are narrowed back after checking R = G = B.
 */
async function decode(png: Uint8Array, grey = false) {
	const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
	if (!grey) return { data: new Uint8Array(data), ...info };
	const alpha = info.channels === 4;
	const step = info.channels;
	const out = new Uint8Array((data.length / step) * (alpha ? 2 : 1));
	for (let p = 0, o = 0; p < data.length; p += step) {
		expect(data[p]).toBe(data[p + 1]);
		expect(data[p]).toBe(data[p + 2]);
		out[o++] = data[p]!;
		if (alpha) out[o++] = data[p + 3]!;
	}
	return { data: out, ...info, channels: alpha ? 2 : 1 };
}

/** IHDR's bit depth and colour type, and every chunk's type, checking each CRC. */
function chunks(png: Uint8Array) {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const types: string[] = [];
	for (let at = 8; at < png.length;) {
		const length = view.getUint32(at);
		const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
		expect(view.getUint32(at + 8 + length)).toBe(crc32(png.subarray(at + 4, at + 8 + length)));
		types.push(type);
		at += 12 + length;
	}
	return { bitDepth: png[24], colorType: png[25], types };
}

function noise(length: number, seed = 7): Uint8Array {
	const out = new Uint8Array(length);
	let x = seed;
	for (let i = 0; i < length; i++) {
		x = (x * 1103515245 + 12345) >>> 0;
		out[i] = x >>> 24;
	}
	return out;
}

describe('encodePng', () => {
	it('writes photos as 8-bit RGB that decodes to the same pixels', async () => {
		const image: RawImage = { width: 37, height: 23, channels: 3, data: noise(37 * 23 * 3) };
		const png = await encodePng(image);
		expect(chunks(png)).toMatchObject({ bitDepth: 8, colorType: 2, types: ['IHDR', 'IDAT', 'IEND'] });
		const out = await decode(png);
		expect([out.width, out.height, out.channels]).toEqual([37, 23, 3]);
		expect(out.data).toEqual(image.data);
	});

	it('keeps alpha (RGBA and grey + alpha)', async () => {
		const rgba: RawImage = { width: 20, height: 9, channels: 4, data: noise(20 * 9 * 4, 3) };
		const a = await decode(await encodePng(rgba));
		expect(a.channels).toBe(4);
		expect(a.data).toEqual(rgba.data);

		const ga: RawImage = { width: 15, height: 15, channels: 2, data: noise(15 * 15 * 2, 5) };
		const png = await encodePng(ga);
		expect(chunks(png)).toMatchObject({ bitDepth: 8, colorType: 4 });
		const b = await decode(png, true);
		expect(b.channels).toBe(2);
		expect(b.data).toEqual(ga.data);
	});

	it('uses every row filter correctly on smooth gradients', async () => {
		const width = 64;
		const height = 40;
		const data = new Uint8Array(width * height);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) data[y * width + x] = (x * 3 + y * 5) & 255;
		const png = await encodePng({ width, height, channels: 1, data });
		expect(chunks(png)).toMatchObject({ bitDepth: 8, colorType: 0 });
		expect((await decode(png, true)).data).toEqual(data);
		// Filtering makes a gradient compress far below its raw size.
		expect(png.length).toBeLessThan(data.length / 4);
	});

	it('writes black-and-white images at 1 bit per pixel', async () => {
		const width = 19;
		const height = 5;
		const data = new Uint8Array(width * height).map((_, i) => ((i * 7) % 3 ? 255 : 0));
		const png = await encodePng({ width, height, channels: 1, data });
		expect(chunks(png)).toMatchObject({ bitDepth: 1, colorType: 0 });
		const out = await decode(png, true);
		expect(out.data).toEqual(data);
	});

	it('writes images with few colours as a palette, with transparency', async () => {
		const colors = [
			[255, 0, 0, 255],
			[0, 128, 255, 255],
			[10, 20, 30, 0],
			[200, 200, 0, 128],
			[0, 0, 0, 255],
		];
		const width = 11;
		const height = 7;
		const data = new Uint8Array(width * height * 4);
		for (let p = 0; p < width * height; p++) data.set(colors[(p * 13) % colors.length]!, p * 4);
		const png = await encodePng({ width, height, channels: 4, data });
		expect(chunks(png)).toMatchObject({
			bitDepth: 4,
			colorType: 3,
			types: ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'],
		});
		const out = await decode(png);
		expect(out.channels).toBe(4);
		expect(out.data).toEqual(data);
	});

	it('leaves out tRNS for opaque palettes', async () => {
		const data = new Uint8Array(6 * 2 * 3).map((_, i) => [40, 90, 10, 220, 30, 200][i % 6]!);
		const png = await encodePng({ width: 6, height: 2, channels: 3, data });
		expect(chunks(png)).toMatchObject({ colorType: 3, bitDepth: 1, types: ['IHDR', 'PLTE', 'IDAT', 'IEND'] });
		expect((await decode(png)).data).toEqual(data);
	});

	it('writes grey pictures stored as RGB(A) as greyscale', async () => {
		const width = 32;
		const height = 4;
		const rgb = new Uint8Array(width * height * 3).map((_, i) => Math.floor(i / 3) * 2);
		const png = await encodePng({ width, height, channels: 3, data: rgb });
		expect(chunks(png)).toMatchObject({ bitDepth: 8, colorType: 0, types: ['IHDR', 'IDAT', 'IEND'] });
		expect((await decode(png, true)).data).toEqual(rgb.filter((_, i) => i % 3 === 0));

		const rgba = new Uint8Array(width * height * 4).map((_, i) =>
			i % 4 === 3 ? i & 255 : Math.floor(i / 4),
		);
		const withAlpha = await encodePng({ width, height, channels: 4, data: rgba });
		expect(chunks(withAlpha)).toMatchObject({ bitDepth: 8, colorType: 4 });
	});

	it('rejects empty or short images', async () => {
		await expect(encodePng({ width: 0, height: 3, channels: 1, data: new Uint8Array() })).rejects.toThrow(
			/no pixels/,
		);
		await expect(encodePng({ width: 4, height: 4, channels: 3, data: new Uint8Array(10) })).rejects.toThrow(
			/incomplete/,
		);
	});
});
