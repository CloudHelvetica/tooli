import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
	concatTransformationMatrix,
	drawObject,
	PDFDocument,
	PDFHexString,
	PDFDict,
	PDFName,
	PDFRawStream,
	popGraphicsState,
	pushGraphicsState,
	type PDFContext,
	type PDFRef,
} from 'pdf-lib';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { encodePng } from '~/lib/png';
import { jpxSize, pdfjsCodecs } from './codecs';
import {
	bigEnough,
	decodeImage,
	describeScan,
	extractImage,
	fileNames,
	findImages,
	thumbnail,
	type ImageCodecs,
} from './logic';

// ----- Fixtures -----

const b64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

/** 8 × 4 CMYK JPEG written by Pillow: left half cyan, right half black, stored Adobe-inverted. */
const CMYK_JPEG = b64(
	'/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB/8AAFAgABAAIBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwCP/gxj/wCcov8A3ZN/79xX9/Ff38VH/wAHzn/OLr/u9n/30ev/2Q==',
);
/** 6 × 4 RGB JPEG of one colour (200, 30, 90). */
const RGB_JPEG = b64(
	'/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAYDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxSiiirP7VP//Z',
);
/** 6 × 4 lossless JPEG 2000 (JP2 file): left half red, right half green. */
const JP2 = b64(
	'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAABAAAAAYAAwcHAAAAAAAPY29scgEAAAAAABAAAAC5anAyY/9P/1EALwAAAAAABgAAAAQAAAAAAAAAAAAAAAYAAAAEAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAIEBAAB/1wACkBASEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAOwAB/5PfgBgC3NPfgBgFjNvfgBAJP8faBAAAJ8faBAAIN4DH2ggADg//f8/ADA0F34D/2Q==',
);
/** 64 × 32 CCITT group 4 data (from a TIFF): a 33 × 13 box at (8, 8), the other colour from the background. */
const G4 = b64('JqB4b//8iiX///////+P///ABABA');

let codecs: ImageCodecs;
beforeAll(async () => {
	const lib = await import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs');
	const wasm = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'wasm');
	codecs = pdfjsCodecs(lib, async (file) => new Uint8Array(await readFile(join(wasm, file))));
});

/** Decode a PNG with sharp (libspng), an independent reader, as RGBA. */
async function readPng(png: Uint8Array) {
	expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
	const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	return { width: info.width, height: info.height, rgba: [...data] };
}

const pixel = (img: { width: number; rgba: number[] }, x: number, y: number) =>
	img.rgba.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4);

type Dict = Record<string, unknown>;

function image(context: PDFContext, dict: Dict, data: Uint8Array): PDFRef {
	return context.register(
		PDFRawStream.of(
			context.obj({ Type: 'XObject', Subtype: 'Image', ...dict } as never) as unknown as PDFDict,
			data,
		),
	);
}

/** A document with one page per list, each drawing the listed images. */
async function pdfWith(build: (context: PDFContext) => PDFRef[][]): Promise<PDFDocument> {
	const doc = await PDFDocument.create();
	for (const refs of build(doc.context)) {
		const page = doc.addPage([200, 200]);
		refs.forEach((ref, i) => {
			const n = page.node.newXObject(`Im${i}`, ref);
			page.pushOperators(
				pushGraphicsState(),
				concatTransformationMatrix(50, 0, 0, 50, 10 + i * 60, 10),
				drawObject(n),
				popGraphicsState(),
			);
		});
	}
	return PDFDocument.load(await doc.save());
}

async function extractOnly(doc: PDFDocument, index = 0) {
	const scan = findImages(doc);
	const img = scan.images[index]!;
	return { img, bytes: await extractImage(doc, img, codecs, encodePng) };
}

// ----- Tests -----

describe('pdf-extract-images: decoding', () => {
	it('saves Deflate RGB with a PNG predictor as an identical PNG', async () => {
		const width = 5;
		const height = 3;
		const pixels = Array.from({ length: width * height }, (_, p) => [
			p * 10,
			255 - p * 7,
			(p * 37) % 256,
		]).flat();
		// PNG "Sub" predictor rows: filter byte 1, then differences from the pixel to the left.
		const rows: number[] = [];
		for (let y = 0; y < height; y++) {
			rows.push(1);
			for (let x = 0; x < width * 3; x++) {
				const i = y * width * 3 + x;
				rows.push((pixels[i]! - (x >= 3 ? pixels[i - 3]! : 0)) & 255);
			}
		}
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{
						Width: width,
						Height: height,
						ColorSpace: 'DeviceRGB',
						BitsPerComponent: 8,
						Filter: 'FlateDecode',
						DecodeParms: { Predictor: 15, Colors: 3, Columns: width },
					},
					context.flateStream(new Uint8Array(rows)).contents,
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img).toMatchObject({ output: 'png', encoding: 'Deflate', colorSpace: 'RGB', width: 5, height: 3 });
		const png = await readPng(bytes);
		expect(png.rgba).toEqual(
			Array.from({ length: width * height }, (_, p) => [...pixels.slice(p * 3, p * 3 + 3), 255]).flat(),
		);
	});

	it('applies decode arrays and writes 1-bit images as black and white', async () => {
		// 10 × 2, 1 bit per pixel, rows padded to 2 bytes. Decode [1 0]: 1 bits are black.
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{ Width: 10, Height: 2, ColorSpace: 'DeviceGray', BitsPerComponent: 1, Decode: [1, 0] },
					new Uint8Array([0b10000000, 0b01000000, 0xff, 0xc0]),
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img.colorSpace).toBe('Black and white');
		const png = await readPng(bytes);
		expect(png.rgba.filter((_, i) => i % 4 === 0)).toEqual([
			0, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
		]);
		expect(bytes[24]).toBe(1); // PNG bit depth
	});

	it('looks colours up in palettes (4 bits per index)', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{
						Width: 3,
						Height: 1,
						ColorSpace: ['Indexed', 'DeviceRGB', 2, PDFHexString.of('ff000000ff000000ff')],
						BitsPerComponent: 4,
					},
					new Uint8Array([0x21, 0x00]),
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img.colorSpace).toBe('Palette (RGB)');
		const png = await readPng(bytes);
		expect(png.rgba).toEqual([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255]);
	});

	it('converts CMYK, Lab, spot colours and 16-bit samples', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{ Width: 2, Height: 1, ColorSpace: 'DeviceCMYK', BitsPerComponent: 8 },
					new Uint8Array([255, 0, 0, 0, 0, 0, 0, 128]),
				),
				image(
					context,
					{
						Width: 1,
						Height: 1,
						ColorSpace: ['Lab', { WhitePoint: [0.9642, 1, 0.8249], Range: [-128, 127, -128, 127] }],
						BitsPerComponent: 8,
					},
					new Uint8Array([255, 128, 128]),
				),
				image(
					context,
					{
						Width: 2,
						Height: 1,
						ColorSpace: [
							'Separation',
							'Spot',
							'DeviceCMYK',
							{ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.2, 1, 0], N: 1 },
						],
						BitsPerComponent: 8,
					},
					new Uint8Array([0, 255]),
				),
				image(
					context,
					{ Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 16 },
					new Uint8Array([0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x12, 0x34, 0x7f, 0xff, 0x00, 0x80]),
				),
			],
		]);
		const scan = findImages(doc);
		expect(scan.images.map((i) => i.colorSpace)).toEqual(['CMYK', 'Lab', 'Spot colour', 'RGB']);
		const [cmyk, lab, spot, deep] = await Promise.all(
			scan.images.map(async (i) => readPng(await extractImage(doc, i, codecs, encodePng))),
		);
		expect(pixel(cmyk!, 0, 0)).toEqual([0, 255, 255, 255]);
		expect(pixel(cmyk!, 1, 0)).toEqual([127, 127, 127, 255]);
		// L* 100, a* 0, b* 0: white.
		expect(
			pixel(lab!, 0, 0)
				.slice(0, 3)
				.every((v) => v >= 250),
		).toBe(true);
		// A spot colour plate: no ink is white, full ink black.
		expect([pixel(spot!, 0, 0), pixel(spot!, 1, 0)]).toEqual([
			[255, 255, 255, 255],
			[0, 0, 0, 255],
		]);
		expect(scan.images[2]!.note).toMatch(/greyscale/);
		expect(pixel(deep!, 0, 0)).toEqual([255, 128, 0, 255]);
		expect(pixel(deep!, 1, 0)).toEqual([18, 127, 0, 255]);
		expect(scan.images[3]!.note).toMatch(/8 bits/);
	});

	it('applies soft masks as alpha, resized and un-blended from their matte colour', async () => {
		const doc = await pdfWith((context) => {
			// A 2 × 1 alpha mask stretched over a 4 × 1 image: 255 then 0.
			const smask = image(
				context,
				{ Width: 2, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 },
				new Uint8Array([255, 0]),
			);
			const plain = image(
				context,
				{ Width: 4, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, SMask: smask },
				new Uint8Array([10, 20, 30, 10, 20, 30, 10, 20, 30, 10, 20, 30]),
			);
			// Black pre-blended with a white matte at 50% alpha is stored as 127: un-blended, it is black again.
			const matte = image(
				context,
				{ Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Matte: [1] },
				new Uint8Array([128]),
			);
			const blended = image(
				context,
				{ Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8, SMask: matte },
				new Uint8Array([127]),
			);
			return [[plain, blended]];
		});
		const scan = findImages(doc);
		expect(scan.images).toHaveLength(2);
		expect(scan.images[0]!.transparency).toBe(true);
		const plain = await readPng(await extractImage(doc, scan.images[0]!, codecs, encodePng));
		expect(plain.rgba.filter((_, i) => i % 4 === 3)).toEqual([255, 191, 64, 0]);
		expect(pixel(plain, 0, 0).slice(0, 3)).toEqual([10, 20, 30]);
		const blended = await decodeImage(doc, scan.images[1]!, codecs);
		expect(blended.channels).toBe(2);
		expect([...blended.data]).toEqual([0, 128]);
	});

	it('handles stencil masks, explicit masks and colour-key masks', async () => {
		const doc = await pdfWith((context) => {
			const stencil = image(context, { Width: 4, Height: 1, ImageMask: true }, new Uint8Array([0b01100000]));
			const maskOf = image(context, { Width: 2, Height: 1, ImageMask: true }, new Uint8Array([0b01000000]));
			const masked = image(
				context,
				{ Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Mask: maskOf },
				new Uint8Array([255, 0, 0, 0, 255, 0]),
			);
			const keyed = image(
				context,
				{
					Width: 3,
					Height: 1,
					ColorSpace: 'DeviceRGB',
					BitsPerComponent: 8,
					Mask: [250, 255, 250, 255, 250, 255],
				},
				new Uint8Array([255, 255, 255, 0, 0, 0, 252, 251, 255]),
			);
			return [[stencil, masked, keyed]];
		});
		const scan = findImages(doc);
		expect(scan.images.map((i) => [i.colorSpace, i.transparency])).toEqual([
			['Stencil mask', true],
			['RGB', true],
			['RGB', true],
		]);
		const [stencil, masked, keyed] = await Promise.all(
			scan.images.map(async (i) => readPng(await extractImage(doc, i, codecs, encodePng))),
		);
		// Sample 0 paints (black); 1 leaves the page alone (transparent).
		expect(stencil!.rgba).toEqual([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255]);
		// As Poppler draws it: the image shows where the mask's sample is 0.
		expect(masked!.rgba.filter((_, i) => i % 4 === 3)).toEqual([255, 0]);
		expect(keyed!.rgba.filter((_, i) => i % 4 === 3)).toEqual([0, 255, 0]);
	});

	it('saves RGB JPEGs exactly as stored', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{ Width: 6, Height: 4, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' },
					RGB_JPEG,
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img).toMatchObject({ output: 'jpg', encoding: 'JPEG', bytes: RGB_JPEG.length });
		expect(bytes).toEqual(RGB_JPEG);
		// Previews decode it with the same codec.
		const decoded = await decodeImage(doc, img, codecs);
		expect([decoded.width, decoded.height, decoded.channels]).toEqual([6, 4, 3]);
		expect(Math.abs(decoded.data[0]! - 200)).toBeLessThan(6);
	});

	it('turns CMYK JPEGs into RGB PNGs, following the decode array as PDF readers do', async () => {
		const jpeg = (Decode?: number[]) => (context: PDFContext) =>
			image(
				context,
				{
					Width: 8,
					Height: 4,
					ColorSpace: 'DeviceCMYK',
					BitsPerComponent: 8,
					Filter: 'DCTDecode',
					...(Decode ? { Decode } : {}),
				},
				CMYK_JPEG,
			);
		const doc = await pdfWith((context) => [[jpeg([1, 0, 1, 0, 1, 0, 1, 0])(context), jpeg()(context)]]);
		const scan = findImages(doc);
		expect(scan.images.map((i) => i.output)).toEqual(['png', 'png']);
		expect(scan.images[0]!.note).toMatch(/CMYK/);
		const inverted = await readPng(await extractImage(doc, scan.images[0]!, codecs, encodePng));
		// Cyan on the left, black on the right (JPEG blurs the edge a little).
		const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 12);
		expect(near(pixel(inverted, 0, 0), [0, 255, 255, 255])).toBe(true);
		expect(near(pixel(inverted, 7, 3), [0, 0, 0, 255])).toBe(true);
		// Without a decode array, the stored (inverted) values are taken as they are, as Poppler and Acrobat do.
		const raw = await readPng(await extractImage(doc, scan.images[1]!, codecs, encodePng));
		expect(near(pixel(raw, 0, 0), [255, 0, 0, 255])).toBe(false);
		expect(pixel(raw, 0, 0)[0]! < 60).toBe(true);
	});

	it('saves JPEG 2000 as stored and decodes it for previews', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{ Width: 6, Height: 4, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'JPXDecode' },
					JP2,
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img).toMatchObject({ output: 'jp2', encoding: 'JPEG 2000' });
		expect(bytes).toEqual(JP2);
		expect(jpxSize(JP2)).toEqual({ width: 6, height: 4 });
		const decoded = await decodeImage(doc, img, codecs);
		expect([decoded.width, decoded.height, decoded.channels]).toEqual([6, 4, 4]);
		expect([...decoded.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
		expect([...decoded.data.subarray(5 * 4, 6 * 4)]).toEqual([0, 255, 0, 255]);
	});

	it('decodes CCITT fax images', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{
						Width: 64,
						Height: 32,
						ColorSpace: 'DeviceGray',
						BitsPerComponent: 1,
						Filter: 'CCITTFaxDecode',
						DecodeParms: { K: -1, Columns: 64, Rows: 32 },
					},
					G4,
				),
			],
		]);
		const { img, bytes } = await extractOnly(doc);
		expect(img).toMatchObject({ encoding: 'CCITT fax', output: 'png', colorSpace: 'Black and white' });
		const png = await readPng(bytes);
		// As Poppler renders this stream: black background, white box from (8, 8) to (40, 20).
		expect(pixel(png, 2, 2)).toEqual([0, 0, 0, 255]);
		expect(pixel(png, 20, 14)).toEqual([255, 255, 255, 255]);
		expect(pixel(png, 40, 20)).toEqual([255, 255, 255, 255]);
		expect(pixel(png, 41, 21)).toEqual([0, 0, 0, 255]);
	});

	it('explains images it cannot save', async () => {
		const doc = await pdfWith((context) => [
			[
				image(
					context,
					{
						Width: 2,
						Height: 2,
						ColorSpace: [
							'DeviceN',
							['Cyan', 'Spot'],
							'DeviceCMYK',
							{ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 },
						],
						BitsPerComponent: 8,
					},
					new Uint8Array(8),
				),
				image(
					context,
					{ Width: 2, Height: 2, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'Unknown' },
					new Uint8Array(4),
				),
			],
		]);
		const scan = findImages(doc);
		expect(scan.images.map((i) => i.problem)).toEqual([
			"Multi-ink (DeviceN) colour isn't supported",
			'Unknown compression (Unknown)',
		]);
		await expect(extractImage(doc, scan.images[0]!, codecs, encodePng)).rejects.toThrow(/DeviceN/);
	});
});

describe('pdf-extract-images: finding images', () => {
	it('lists each picture once, on the first page it appears, following forms and annotations', async () => {
		const doc = await PDFDocument.create();
		const { context } = doc;
		const gray = (value: number, size = 20) =>
			image(
				context,
				{ Width: size, Height: size, ColorSpace: 'DeviceGray', BitsPerComponent: 8 },
				new Uint8Array(size * size).fill(value),
			);
		const shared = gray(10);
		const copy = gray(10); // same pixels, another object
		const other = gray(200);
		const tiny = gray(50, 4);
		const inForm = gray(99);
		const inStamp = gray(77);
		const form = context.register(
			context.stream('/Im0 Do', {
				Type: 'XObject',
				Subtype: 'Form',
				BBox: [0, 0, 1, 1],
				Resources: { XObject: { Im0: inForm } },
			}),
		);
		const appearance = context.register(
			context.stream('/S Do', {
				Type: 'XObject',
				Subtype: 'Form',
				BBox: [0, 0, 10, 10],
				Resources: { XObject: { S: inStamp } },
			}),
		);
		const p1 = doc.addPage([100, 100]);
		p1.node.newXObject('A', shared);
		p1.node.newXObject('T', tiny);
		const p2 = doc.addPage([100, 100]);
		p2.node.newXObject('B', shared);
		p2.node.newXObject('C', copy);
		p2.node.newXObject('F', form);
		const p3 = doc.addPage([100, 100]);
		p3.node.newXObject('D', other);
		p3.node.set(
			PDFName.of('Annots'),
			context.obj([
				context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 10, 10], AP: { N: appearance } }),
			]),
		);
		const loaded = await PDFDocument.load(await doc.save());
		const scan = findImages(loaded);
		expect(scan.images.map((i) => [i.pages, i.copies])).toEqual([
			[[0, 1], 1],
			[[0], 0],
			[[1], 0],
			[[2], 0],
			[[2], 0],
		]);
		expect(scan.duplicates).toBe(1);
		const shown = bigEnough(scan.images, 16);
		expect(shown).toHaveLength(4);
		expect(describeScan(scan, shown)).toBe(
			'4 images on 3 pages · 1 smaller one hidden · 1 duplicate left out',
		);
		expect(fileNames('report', shown)).toEqual([
			'report-p1-1.png',
			'report-p2-1.png',
			'report-p3-1.png',
			'report-p3-2.png',
		]);
	});

	it('describes a PDF without images', async () => {
		const doc = await PDFDocument.create();
		doc.addPage();
		const scan = findImages(await PDFDocument.load(await doc.save()));
		expect(describeScan(scan, [])).toBe('No images found in this PDF (1 page).');
	});

	it('makes small previews with alpha averaged correctly', () => {
		const data = new Uint8Array(4 * 4 * 2);
		for (let p = 0; p < 16; p++) data.set(p % 2 ? [255, 255] : [0, 0], p * 2);
		const thumb = thumbnail({ width: 4, height: 4, channels: 2, data }, 2);
		expect([thumb.width, thumb.height]).toEqual([2, 2]);
		// Transparent pixels don't darken the colour: white at half opacity.
		expect([...thumb.data.subarray(0, 4)]).toEqual([255, 255, 255, 128]);
	});
});
