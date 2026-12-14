/**
 * Image codecs backed by pdf.js's standalone decoders: JPEG in JavaScript,
 * JBIG2, CCITT fax and JPEG 2000 in WebAssembly (the same files pdf.js uses
 * to render pages, served from /vendor/pdfjs/wasm/). `pdfjsCodecs` takes the
 * library and a way to read the WebAssembly files, so tests can use it in Node.
 */
import type * as Decoders from 'pdfjs-dist/image_decoders/pdf.image_decoders.mjs';
import type { DecodedSamples, ImageCodecs } from './logic';

type Library = typeof Decoders;

export function pdfjsCodecs(lib: Library, readWasm: (file: string) => Promise<Uint8Array>): ImageCodecs {
	const options = {
		useWasm: true,
		useWorkerFetch: false,
		wasmUrl: '',
		getHandler: () => ({
			sendWithPromise: (_: string, { filename }: { filename: string }) => readWasm(filename),
		}),
	};
	lib.Jbig2Image.setOptions(options);
	lib.JpxImage.setOptions(options);

	return {
		async jpeg(data, colorTransform) {
			const jpeg = new lib.JpegImage(colorTransform === undefined ? {} : { colorTransform });
			jpeg.parse(data);
			const { width, height, numComponents } = jpeg;
			// isSourcePDF: no Adobe-style inversion of CMYK; the PDF's Decode array says what to do.
			const samples = jpeg.getData({ width, height, isSourcePDF: true });
			return {
				width,
				height,
				components: numComponents,
				data: new Uint8Array(samples.buffer, samples.byteOffset, samples.length),
			};
		},
		jbig2(data, width, height, globals) {
			return lib.Jbig2Image.instance.decode(
				stripJbig2Header(data),
				width,
				height,
				globals ? stripJbig2Header(globals) : null,
			);
		},
		ccitt(data, width, height, params) {
			return lib.Jbig2Image.instance.decode(data, width, height, null, params);
		},
		async jpx(data, reduce): Promise<DecodedSamples> {
			const size = jpxSize(data);
			const factor = 2 ** reduce;
			const out = await lib.JpxImage.instance.decode(data, { numComponents: 0, reducePower: reduce });
			const width = Math.ceil(size.width / factor);
			const height = Math.ceil(size.height / factor);
			if (out.length !== width * height * 4) throw new Error("This JPEG 2000 image couldn't be read.");
			return { width, height, components: 4, data: new Uint8Array(out.buffer, out.byteOffset, out.length) };
		},
	};
}

/** A JBIG2 file header (embedded streams shouldn't have one, but some do). */
function stripJbig2Header(bytes: Uint8Array): Uint8Array {
	const magic = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
	if (bytes.length < 9 || !magic.every((b, i) => bytes[i] === b)) return bytes;
	return bytes.subarray(bytes[8]! & 2 ? 9 : 13);
}

/** Width and height from a JPEG 2000 codestream's SIZ marker (the one right after its start marker). */
export function jpxSize(data: Uint8Array): { width: number; height: number } {
	for (let i = 0; i + 22 < data.length; i++) {
		if (data[i] === 0xff && data[i + 1] === 0x4f && data[i + 2] === 0xff && data[i + 3] === 0x51) {
			const view = new DataView(data.buffer, data.byteOffset + i + 4);
			const xsiz = view.getUint32(4);
			const ysiz = view.getUint32(8);
			const xo = view.getUint32(12);
			const yo = view.getUint32(16);
			return { width: xsiz - xo, height: ysiz - yo };
		}
	}
	throw new Error("This JPEG 2000 image couldn't be read.");
}

let browser: Promise<ImageCodecs> | undefined;

/** The codecs for the page: pdf.js's decoders load on first use, WebAssembly from our own server. */
export function browserCodecs(): Promise<ImageCodecs> {
	browser ??= Promise.all([
		import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs'),
		import('~/lib/url'),
	]).then(([lib, { url }]) =>
		pdfjsCodecs(lib, async (file) => {
			const response = await fetch(new URL(url(`/vendor/pdfjs/wasm/${file}`), location.href));
			if (!response.ok) throw new Error('An image decoder is missing. Reload the page and try again.');
			return new Uint8Array(await response.arrayBuffer());
		}),
	);
	return browser;
}
