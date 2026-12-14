/** The parts of pdf.js's standalone image decoders this tool uses (the package ships no types for them). */
declare module 'pdfjs-dist/image_decoders/pdf.image_decoders.mjs' {
	export class JpegImage {
		constructor(options?: { colorTransform?: number; decodeTransform?: Int32Array });
		width: number;
		height: number;
		numComponents: number;
		parse(data: Uint8Array): void;
		getData(options: {
			width: number;
			height: number;
			forceRGB?: boolean;
			forceRGBA?: boolean;
			isSourcePDF?: boolean;
		}): Uint8Array | Uint8ClampedArray;
	}

	interface WasmHandler {
		sendWithPromise(name: string, data: { kind: string; filename: string }): Promise<Uint8Array>;
	}

	interface WasmOptions {
		useWasm: boolean;
		useWorkerFetch: boolean;
		wasmUrl: string;
		getHandler?: () => WasmHandler;
	}

	export class Jbig2Image {
		static setOptions(options: WasmOptions): void;
		static readonly instance: Jbig2Image;
		decode(
			data: Uint8Array,
			width: number,
			height: number,
			globals: Uint8Array | null,
			ccitt?: {
				K: number;
				EndOfLine: boolean;
				EncodedByteAlign: boolean;
				BlackIs1: boolean;
				Columns: number;
				Rows: number;
			},
		): Promise<Uint8Array>;
	}

	export class JpxImage {
		static setOptions(options: WasmOptions): void;
		static readonly instance: JpxImage;
		decode(
			data: Uint8Array,
			options?: {
				numComponents?: number;
				isIndexedColormap?: boolean;
				smaskInData?: boolean;
				reducePower?: number;
			},
		): Promise<Uint8Array | Uint8ClampedArray>;
	}
}
