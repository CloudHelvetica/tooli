import {
	concatTransformationMatrix,
	decodePDFRawStream,
	drawObject,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFNumber,
	PDFRawStream,
	popGraphicsState,
	pushGraphicsState,
	StandardFonts,
	type PDFContext,
	type PDFRef,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { viewPages } from '~/lib/testing/pdfjs';
import {
	breakdown,
	compressPdf,
	deflateStreams,
	describeResult,
	isSigned,
	LEVELS,
	looksLikePhoto,
	mergeDuplicates,
	targetSize,
	unpredict,
	type Bitmap,
	type CompressOptions,
	type ImageCodec,
} from './logic';

// ----- A stand-in for the browser's image codec -----

interface FakeImage extends Bitmap {
	rgba: Uint8ClampedArray;
}

/** Nearest-neighbour resizing, and "JPEGs" whose size follows pixels × quality like real ones. */
function fakeCodec() {
	const calls = { decoded: 0, encoded: 0, released: 0 };
	const resize = (rgba: Uint8ClampedArray, w: number, h: number, width: number, height: number) => {
		const out = new Uint8ClampedArray(width * height * 4);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const from = (Math.floor((y * h) / height) * w + Math.floor((x * w) / width)) * 4;
				out.set(rgba.subarray(from, from + 4), (y * width + x) * 4);
			}
		return out;
	};
	const codec: ImageCodec<FakeImage> = {
		async decodeJpeg(bytes, width, height) {
			calls.decoded++;
			if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
			return { width, height, rgba: new Uint8ClampedArray(width * height * 4).fill(200) };
		},
		async fromPixels(rgba, w, h, width, height) {
			return { width, height, rgba: resize(rgba, w, h, width, height) };
		},
		async encodeJpeg(image, quality) {
			calls.encoded++;
			const out = new Uint8Array(Math.max(4, Math.round((image.width * image.height * quality) / 400)));
			out.set([0xff, 0xd8]);
			return out;
		},
		async pixels(image) {
			return image.rgba;
		},
		release() {
			calls.released++;
		},
	};
	return { codec, calls };
}

// ----- Fixtures -----

const OPTIONS: CompressOptions = { images: true, dpi: 150, quality: 75, removeExtras: true };

function noise(length: number, seed = 1): Uint8Array {
	const out = new Uint8Array(length);
	let x = seed;
	for (let i = 0; i < length; i++) {
		x = (x * 1103515245 + 12345) >>> 0;
		out[i] = x >>> 24;
	}
	return out;
}

/** A stand-in JPEG image object: a JPEG header and incompressible bytes. */
function jpeg(context: PDFContext, width: number, height: number, colorSpace = 'DeviceRGB'): PDFRef {
	const bytes = noise(width * height);
	bytes.set([0xff, 0xd8]);
	return context.register(
		context.stream(bytes, {
			Type: 'XObject',
			Subtype: 'Image',
			Width: width,
			Height: height,
			ColorSpace: colorSpace,
			BitsPerComponent: 8,
			Filter: 'DCTDecode',
		}),
	);
}

function raw(context: PDFContext, width: number, height: number, samples: Uint8Array, extra = {}): PDFRef {
	return context.register(
		context.flateStream(samples, {
			Type: 'XObject',
			Subtype: 'Image',
			Width: width,
			Height: height,
			ColorSpace: 'DeviceRGB',
			BitsPerComponent: 8,
			...extra,
		}),
	);
}

/** Two flat colours in stripes: a chart or logo, not a photo. */
function stripes(width: number, height: number): Uint8Array {
	const out = new Uint8Array(width * height * 3);
	for (let p = 0; p < width * height; p++) out.set(p % width < width / 2 ? [255, 0, 0] : [0, 0, 255], p * 3);
	return out;
}

/** A one-page PDF with the given images drawn at the given sizes in points, and some text. */
async function pdfWith(draw: (doc: PDFDocument) => [PDFRef, number, number][]): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const page = doc.addPage([612, 792]);
	const font = await doc.embedFont(StandardFonts.Helvetica);
	page.drawText('Quarterly report', { x: 72, y: 720, size: 18, font });
	for (const [index, [ref, width, height]] of draw(doc).entries()) {
		const name = page.node.newXObject(`Im${index}`, ref);
		page.pushOperators(
			pushGraphicsState(),
			concatTransformationMatrix(width, 0, 0, height, 72, 72),
			drawObject(name),
			popGraphicsState(),
		);
	}
	return doc.save();
}

function images(doc: PDFDocument): PDFRawStream[] {
	return doc.context
		.enumerateIndirectObjects()
		.map(([, obj]) => obj)
		.filter(
			(obj): obj is PDFRawStream =>
				obj instanceof PDFRawStream && obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'),
		);
}

const num = (dict: PDFDict, key: string) => dict.lookup(PDFName.of(key), PDFNumber).asNumber();
const filter = (stream: PDFRawStream) => stream.dict.lookup(PDFName.of('Filter'))?.toString();

// ----- Tests -----

describe('targetSize', () => {
	it('shrinks images sharper than asked, keeping their shape', () => {
		// 3000 × 1500 pixels shown 10 × 5 inches = 300 dpi → 150 dpi.
		expect(targetSize(3000, 1500, { width: 720, height: 360 }, 150)).toEqual({ width: 1500, height: 750 });
		// Stretched: the axis that needs more pixels wins.
		expect(targetSize(1000, 1000, { width: 72, height: 288 }, 100)).toEqual({ width: 400, height: 400 });
	});

	it("leaves images that are only a little sharper, or whose size isn't known", () => {
		expect(targetSize(1800, 900, { width: 720, height: 360 }, 150)).toEqual({ width: 1800, height: 900 });
		expect(targetSize(3000, 1500, undefined, 150)).toEqual({ width: 3000, height: 1500 });
		expect(targetSize(3000, 1500, { width: 720, height: 360 }, 0)).toEqual({ width: 3000, height: 1500 });
	});
});

describe('image helpers', () => {
	it('tells photos from flat graphics', () => {
		expect(looksLikePhoto(noise(300 * 300 * 3), 3)).toBe(true);
		expect(looksLikePhoto(noise(100 * 100), 1)).toBe(true);
		expect(looksLikePhoto(stripes(300, 300), 3)).toBe(false);
	});

	it('undoes every PNG predictor and the TIFF one', () => {
		const colors = 3;
		const columns = 4;
		const row = colors * columns;
		const rows = [noise(row, 3), noise(row, 4), noise(row, 5)];
		const expected = rows.flatMap((r) => [...r]);
		/** Encode each row with PNG filter `types[r]`, as an encoder would. */
		const encode = (types: number[]) => {
			const out: number[] = [];
			rows.forEach((current, r) => {
				const previous = rows[r - 1] ?? new Uint8Array(row);
				out.push(types[r]!);
				for (let i = 0; i < row; i++) {
					const left = i >= colors ? current[i - colors]! : 0;
					const up = previous[i]!;
					const upLeft = i >= colors ? previous[i - colors]! : 0;
					const p = left + up - upLeft;
					const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
					const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
					out.push((current[i]! - [0, left, up, (left + up) >> 1, paeth][types[r]!]!) & 255);
				}
			});
			return new Uint8Array(out);
		};
		for (const types of [
			[0, 1, 2],
			[3, 3, 3],
			[4, 4, 4],
			[2, 4, 1],
		])
			expect([...unpredict(encode(types), 15, colors, columns)!]).toEqual(expected);
		// TIFF predictor 2: each sample is stored as the difference from the one to its left.
		const tiff = new Uint8Array([10, 20, 30, 5, 5, 5]);
		expect([...unpredict(tiff, 2, 3, 2)!]).toEqual([10, 20, 30, 15, 25, 35]);
		expect(unpredict(new Uint8Array([9, 1, 2, 3]), 10, 3, 1)).toBeUndefined();
	});
});

describe('compressPdf', () => {
	it('shrinks a photo shown smaller than its resolution, and keeps the text', async () => {
		// 600 × 300 pixels shown 2 × 1 inches: 300 dpi.
		const input = await pdfWith((doc) => [[jpeg(doc.context, 600, 300), 144, 72]]);
		const { codec, calls } = fakeCodec();
		const result = await compressPdf(input, OPTIONS, codec);
		expect(result.images).toBe(1);
		expect(result.bytes.length).toBeLessThan(input.length / 2);
		const out = await PDFDocument.load(result.bytes);
		const [img] = images(out);
		expect([num(img!.dict, 'Width'), num(img!.dict, 'Height')]).toEqual([300, 150]);
		expect(filter(img!)).toBe('/DCTDecode');
		expect(img!.dict.lookup(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceRGB'));
		expect(calls.released).toBe(calls.decoded);
		const [page] = await viewPages(result.bytes);
		expect(page!.text).toContain('Quarterly report');
	});

	it('re-encodes a photo at full size when it is shown large, and turns grey images into RGB JPEGs', async () => {
		// 200 × 200 pixels over 4 inches: 50 dpi, no resizing.
		const input = await pdfWith((doc) => [[jpeg(doc.context, 200, 200, 'DeviceGray'), 288, 288]]);
		const result = await compressPdf(input, OPTIONS, fakeCodec().codec);
		const [img] = images(await PDFDocument.load(result.bytes));
		expect([num(img!.dict, 'Width'), num(img!.dict, 'Height')]).toEqual([200, 200]);
		expect(img!.dict.lookup(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceRGB'));
	});

	it('keeps the original when re-encoding saves too little', async () => {
		const input = await pdfWith((doc) => [[jpeg(doc.context, 100, 100), 288, 288]]);
		const before = images(await PDFDocument.load(input))[0]!.contents;
		const { codec } = fakeCodec();
		// Only 5% smaller than the 10,000 bytes there now.
		codec.encodeJpeg = async () => new Uint8Array(9500).fill(0xff);
		const result = await compressPdf(input, OPTIONS, codec);
		expect(result.images).toBe(0);
		expect(images(await PDFDocument.load(result.bytes))[0]!.contents).toEqual(before);
	});

	it('turns uncompressed photos into JPEGs, and shrinks graphics without loss', async () => {
		const input = await pdfWith((doc) => [
			[raw(doc.context, 400, 400, noise(400 * 400 * 3)), 72, 72],
			[raw(doc.context, 400, 400, stripes(400, 400)), 72, 72],
		]);
		const result = await compressPdf(input, OPTIONS, fakeCodec().codec);
		expect(result.images).toBe(2);
		const [photo, graphic] = images(await PDFDocument.load(result.bytes));
		expect(filter(photo!)).toBe('/DCTDecode');
		expect(num(photo!.dict, 'Width')).toBe(150);
		expect(filter(graphic!)).toBe('/FlateDecode');
		expect([num(graphic!.dict, 'Width'), num(graphic!.dict, 'Height')]).toEqual([150, 150]);
		const samples = decodePDFRawStream(graphic!).decode();
		expect(samples.length).toBe(150 * 150 * 3);
		expect([...samples.subarray(0, 3)]).toEqual([255, 0, 0]);
		expect([...samples.subarray(149 * 3, 150 * 3)]).toEqual([0, 0, 255]);
	});

	it('reads images stored with a PNG predictor', async () => {
		const width = 300;
		const height = 300;
		const samples = noise(width * height * 3);
		// "Up" filter on every row.
		const rows = new Uint8Array(height * (width * 3 + 1));
		for (let y = 0; y < height; y++) {
			rows[y * (width * 3 + 1)] = 2;
			for (let i = 0; i < width * 3; i++) {
				const up = y ? samples[(y - 1) * width * 3 + i]! : 0;
				rows[y * (width * 3 + 1) + 1 + i] = (samples[y * width * 3 + i]! - up) & 255;
			}
		}
		const input = await pdfWith((doc) => [
			[
				raw(doc.context, width, height, rows, {
					DecodeParms: { Predictor: 12, Colors: 3, Columns: width, BitsPerComponent: 8 },
				}),
				72,
				72,
			],
		]);
		const result = await compressPdf(input, OPTIONS, fakeCodec().codec);
		expect(result.images).toBe(1);
	});

	it('leaves images alone when asked, and those it must not change', async () => {
		const input = await pdfWith((doc) => {
			const c = doc.context;
			const mask = raw(c, 600, 300, noise(600 * 300), { ColorSpace: 'DeviceGray' });
			return [
				[jpeg(c, 600, 300, 'DeviceCMYK'), 144, 72],
				[raw(c, 600, 300, noise(600 * 300 * 3), { Decode: [1, 0, 1, 0, 1, 0] }), 144, 72],
				[raw(c, 600, 300, noise(600 * 300 * 3), { Mask: [0, 10, 0, 10, 0, 10] }), 144, 72],
				[raw(c, 600, 300, noise(600 * 300 * 3), { SMask: mask }), 144, 72],
			];
		});
		const lossless = await compressPdf(input, { ...OPTIONS, images: false }, fakeCodec().codec);
		expect(lossless.images).toBe(0);
		const result = await compressPdf(input, OPTIONS, fakeCodec().codec);
		// Only the image with a soft mask is changed; its mask stays exact.
		expect(result.images).toBe(1);
		const out = images(await PDFDocument.load(result.bytes));
		const mask = out.find((s) => s.dict.lookup(PDFName.of('ColorSpace')) === PDFName.of('DeviceGray'))!;
		expect(num(mask.dict, 'Width')).toBe(600);
		expect(out.filter((s) => filter(s) === '/DCTDecode' && num(s.dict, 'Width') === 300)).toHaveLength(1);
	});

	it('counts images the codec fails on and keeps them', async () => {
		const input = await pdfWith((doc) => [[jpeg(doc.context, 600, 300), 144, 72]]);
		const { codec } = fakeCodec();
		codec.encodeJpeg = async () => {
			throw new Error('no');
		};
		const result = await compressPdf(input, OPTIONS, codec);
		expect(result).toMatchObject({ images: 0, failed: 1 });
		expect(describeResult(result)).toMatch(
			/1 image couldn't be read by this browser and was kept as it was\./,
		);
	});

	it('rejects impossible settings', async () => {
		const input = await pdfWith(() => []);
		await expect(compressPdf(input, { ...OPTIONS, quality: 0 })).rejects.toThrow(/JPEG quality/);
		await expect(compressPdf(input, { ...OPTIONS, dpi: 1.5 })).rejects.toThrow(/resolution/);
		expect(LEVELS.recommended).toMatchObject({ dpi: 150, images: true });
	});
});

describe('lossless clean-up', () => {
	it('merges duplicate streams, including ones that only match once their masks are merged', async () => {
		const doc = await PDFDocument.create();
		const c = doc.context;
		const fontA = c.register(c.flateStream(noise(5000, 7), { Length1: 5000 }));
		const fontB = c.register(c.flateStream(noise(5000, 7), { Length1: 5000 }));
		const maskA = raw(c, 10, 10, noise(100, 9), { ColorSpace: 'DeviceGray' });
		const maskB = raw(c, 10, 10, noise(100, 9), { ColorSpace: 'DeviceGray' });
		const imgA = raw(c, 10, 10, noise(300, 2), { SMask: maskA });
		const imgB = raw(c, 10, 10, noise(300, 2), { SMask: maskB });
		const holder = c.register(c.obj({ A: fontA, B: fontB, Images: [imgA, imgB] }));
		expect(mergeDuplicates(c)).toBe(3);
		const dict = c.lookup(holder, PDFDict);
		expect(dict.get(PDFName.of('B'))).toBe(fontA);
		expect(c.lookup(fontB)).toBeUndefined();
		expect(dict.lookup(PDFName.of('Images'), PDFArray).asArray()).toEqual([imgA, imgA]);
	});

	it('compresses streams stored plainly or with ASCII filters, and leaves the rest', async () => {
		const doc = await PDFDocument.create();
		const c = doc.context;
		const text = 'BT /F1 12 Tf 72 720 Td (Hello) Tj ET\n'.repeat(50);
		const plain = c.register(c.stream(text));
		const hex = c.register(
			c.stream(
				[...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join('') + '>',
				{
					Filter: 'ASCIIHexDecode',
				},
			),
		);
		const predicted = c.register(
			c.stream(text, { Filter: 'FlateDecode', DecodeParms: { Predictor: 12, Columns: 4 } }),
		);
		const xmp = c.register(c.stream(text, { Type: 'Metadata', Subtype: 'XML' }));
		expect(await deflateStreams(c, new Set())).toBe(2);
		for (const ref of [plain, hex]) {
			const stream = c.lookup(ref) as PDFRawStream;
			expect(filter(stream)).toBe('/FlateDecode');
			expect(new TextDecoder().decode(decodePDFRawStream(stream).decode())).toBe(text);
		}
		expect((c.lookup(predicted) as PDFRawStream).contents.length).toBe(text.length);
		expect(filter(c.lookup(xmp) as PDFRawStream)).toBeUndefined();
	});

	it('removes thumbnails and XMP when asked, and still shows the page', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([300, 300]);
		const font = await doc.embedFont(StandardFonts.Helvetica);
		page.drawText('Kept', { x: 20, y: 200, size: 20, font });
		const c = doc.context;
		page.node.set(PDFName.of('Thumb'), raw(c, 50, 50, noise(50 * 50 * 3)));
		doc.catalog.set(PDFName.of('Metadata'), c.register(c.stream('<x:xmpmeta/>', { Type: 'Metadata' })));
		const input = await doc.save();
		const kept = await PDFDocument.load(
			(await compressPdf(input, { ...OPTIONS, removeExtras: false })).bytes,
		);
		expect(kept.getPage(0).node.has(PDFName.of('Thumb'))).toBe(true);
		const result = await compressPdf(input, OPTIONS);
		const out = await PDFDocument.load(result.bytes);
		expect(out.getPage(0).node.has(PDFName.of('Thumb'))).toBe(false);
		expect(out.catalog.has(PDFName.of('Metadata'))).toBe(false);
		expect(images(out)).toHaveLength(0);
		expect((await viewPages(result.bytes))[0]!.text).toContain('Kept');
	});
});

describe('breakdown', () => {
	it('shows what takes up space, and spots signatures', async () => {
		const doc = await PDFDocument.create();
		const page = doc.addPage([300, 300]);
		const c = doc.context;
		page.node.newXObject('Im', jpeg(c, 100, 100));
		const fontFile = c.register(c.stream(noise(3000)));
		c.register(c.obj({ Type: 'FontDescriptor', FontFile2: fontFile }));
		const bytes = await doc.save({ useObjectStreams: false });
		const info = breakdown(await PDFDocument.load(bytes), bytes.length);
		expect(info.images).toEqual({ count: 1, bytes: 10_000 });
		expect(info.fonts).toEqual({ count: 1, bytes: 3000 });
		expect(info.compressible).toBe(1);
		expect(info.signed).toBe(false);
		expect(info.images.bytes + info.fonts.bytes + info.content + info.extras + info.other).toBe(bytes.length);
		c.register(c.obj({ Type: 'Sig', ByteRange: [0, 10, 20, 30], Contents: c.obj('00') }));
		expect(isSigned(c)).toBe(true);
	});
});
