import { deflateSync } from 'node:zlib';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream, type PDFObject } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildTiff, jpegApp1Exif, jpegSegment, pngChunk, PNG_SIGNATURE } from '~/lib/testing/images';
import { concatBytes } from '~/lib/zip';
import {
	displaySize,
	fitImage,
	imageKind,
	imagesToPdf,
	orientationMatrix,
	pageSize,
	PAPER,
	type Box,
	type Layout,
} from './logic';

/** A JPEG pdf-lib can embed (it only reads the frame header), `width`×`height`, with EXIF. */
function jpeg(width: number, height: number, orientation: number): Uint8Array {
	const tiff = buildTiff({
		image: [
			{ tag: 0x010f, type: 'ascii', value: 'SecretCam' },
			{ tag: 0x0112, type: 'short', value: [orientation] },
		],
	});
	return concatBytes([
		new Uint8Array([0xff, 0xd8]),
		jpegApp1Exif(tiff),
		jpegSegment(0xdb, new Uint8Array(65)),
		jpegSegment(0xc0, new Uint8Array([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0])),
		jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
		new Uint8Array([0x12, 0x34, 0xff, 0xd9]),
	]);
}

/** A real, decodable RGB PNG (pdf-lib decodes PNGs), optionally with an EXIF orientation. */
function png(width: number, height: number, orientation = 1): Uint8Array {
	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	ihdr.set([8, 2, 0, 0, 0], 8);
	const raw = new Uint8Array(height * (1 + width * 3)).fill(200);
	for (let row = 0; row < height; row++) raw[row * (1 + width * 3)] = 0;
	return concatBytes([
		PNG_SIGNATURE,
		pngChunk('IHDR', ihdr),
		pngChunk('eXIf', buildTiff({ image: [{ tag: 0x0112, type: 'short', value: [orientation] }] })),
		pngChunk('tEXt', 'Author\0png-secret'),
		pngChunk('IDAT', deflateSync(raw)),
		pngChunk('IEND', new Uint8Array()),
	]);
}

async function pageContent(bytes: Uint8Array, index: number): Promise<string> {
	const doc = await PDFDocument.load(bytes);
	const contents = doc.getPage(index).node.Contents() as PDFObject;
	const streams =
		contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
	return streams
		.map((s) => new TextDecoder().decode(decodePDFRawStream(s as PDFRawStream).decode()))
		.join('\n');
}

const layout = (
	size: Layout['size'],
	orientation: Layout['orientation'] = 'auto',
	margin: Layout['margin'] = 'none',
) => ({
	size,
	orientation,
	margin,
});

describe('layout', () => {
	it('detects embeddable formats', () => {
		expect(imageKind(jpeg(1, 1, 1))).toBe('jpeg');
		expect(imageKind(png(1, 1))).toBe('png');
		expect(imageKind(new TextEncoder().encode('RIFF....WEBP'))).toBeNull();
	});

	it('swaps width and height for quarter-turn orientations', () => {
		expect(displaySize(400, 300, 1)).toEqual([400, 300]);
		expect(displaySize(400, 300, 3)).toEqual([400, 300]);
		for (const o of [5, 6, 7, 8]) expect(displaySize(400, 300, o)).toEqual([300, 400]);
	});

	it('picks page sizes', () => {
		const [w, h] = PAPER.a4;
		expect(pageSize(layout('a4'), 400, 300)).toEqual([h, w]);
		expect(pageSize(layout('a4'), 300, 400)).toEqual([w, h]);
		expect(pageSize(layout('a4', 'portrait'), 400, 300)).toEqual([w, h]);
		expect(pageSize(layout('letter', 'landscape'), 300, 400)).toEqual([792, 612]);
		expect(pageSize(layout('image'), 400, 300)).toEqual([400, 300]);
		expect(pageSize(layout('image', 'auto', 'small'), 400, 300)).toEqual([436, 336]);
	});

	it('fits images inside the margins and centres them', () => {
		expect(fitImage(600, 800, 1200, 600, 0)).toEqual({ x: 0, y: 250, width: 600, height: 300 });
		expect(fitImage(600, 800, 100, 400, 50)).toEqual({ x: 212.5, y: 50, width: 175, height: 700 });
		expect(fitImage(436, 336, 400, 300, 18)).toEqual({ x: 18, y: 18, width: 400, height: 300 });
	});
});

describe('orientationMatrix', () => {
	// Where each stored corner should appear, as (s, t) in the displayed image: s → right, t → down.
	// Stored corners are (u, v) with u → right, v → down. Table from the EXIF specification.
	const display: Record<number, (u: number, v: number) => [number, number]> = {
		1: (u, v) => [u, v],
		2: (u, v) => [1 - u, v],
		3: (u, v) => [1 - u, 1 - v],
		4: (u, v) => [u, 1 - v],
		5: (u, v) => [v, u],
		6: (u, v) => [1 - v, u],
		7: (u, v) => [1 - v, 1 - u],
		8: (u, v) => [v, 1 - u],
	};
	const box: Box = { x: 10, y: 20, width: 300, height: 400 };

	for (let o = 1; o <= 8; o++) {
		it(`maps every stored corner to the right place for orientation ${o}`, () => {
			const [a, b, c, d, e, f] = orientationMatrix(o, box);
			for (const [u, v] of [
				[0, 0],
				[1, 0],
				[0, 1],
				[1, 1],
				[0.25, 0.5],
			] as const) {
				// PDF paints the image into the unit square with its top row at y = 1.
				const [ix, iy] = [u, 1 - v];
				const page = [a * ix + c * iy + e, b * ix + d * iy + f];
				const [s, t] = display[o]!(u, v);
				const expected = [box.x + s * box.width, box.y + (1 - t) * box.height];
				expect(page[0]).toBeCloseTo(expected[0]!);
				expect(page[1]).toBeCloseTo(expected[1]!);
			}
		});
	}
});

describe('imagesToPdf', () => {
	it('makes one page per image, honouring EXIF orientation', async () => {
		// Stored 4 wide × 2 tall, tagged "rotate 90° clockwise": shown 2 wide × 4 tall.
		const pdf = await imagesToPdf(
			[
				{ bytes: jpeg(4, 2, 6), kind: 'jpeg' },
				{ bytes: png(3, 1), kind: 'png' },
			],
			layout('image'),
		);
		const doc = await PDFDocument.load(pdf);
		expect(doc.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([
			[2, 4],
			[3, 1],
		]);
		expect(await pageContent(pdf, 0)).toMatch(/\b0 -4 2 0 0 4 cm\b/);
		expect(await pageContent(pdf, 1)).toMatch(/\b3 0 0 1 0 0 cm\b/);
	});

	it('honours the EXIF orientation of PNGs too, as browsers do', async () => {
		const pdf = await imagesToPdf([{ bytes: png(4, 2, 8), kind: 'png' }], layout('image'));
		const doc = await PDFDocument.load(pdf);
		expect([doc.getPage(0).getWidth(), doc.getPage(0).getHeight()]).toEqual([2, 4]);
		expect(await pageContent(pdf, 0)).toMatch(/\b0 4 -2 0 2 0 cm\b/);
	});

	it('removes camera data from embedded photos and does not stamp metadata', async () => {
		const original = jpeg(4, 2, 1);
		expect(new TextDecoder('latin1').decode(original)).toContain('SecretCam');
		const pdf = new TextDecoder('latin1').decode(
			await imagesToPdf(
				[
					{ bytes: original, kind: 'jpeg' },
					{ bytes: png(2, 2), kind: 'png' },
				],
				layout('a4'),
			),
		);
		expect(pdf).not.toContain('SecretCam');
		expect(pdf).not.toContain('png-secret');
		expect(pdf).not.toMatch(/pdf-lib|Producer/);
	});

	it('names the image that failed', async () => {
		await expect(
			imagesToPdf([{ bytes: new Uint8Array([1, 2, 3]), kind: 'png', name: 'x.png' }], layout('a4')),
		).rejects.toThrow(/^"x.png" couldn't be added/);
		await expect(imagesToPdf([], layout('a4'))).rejects.toThrow('Add at least one image.');
	});
});
