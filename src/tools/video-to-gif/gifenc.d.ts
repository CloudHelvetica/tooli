/** Types for gifenc (MIT, https://github.com/mattdesl/gifenc), which ships none. */
declare module 'gifenc' {
	export type Color = [number, number, number] | [number, number, number, number];
	export type Palette = Color[];
	export type Format = 'rgb565' | 'rgb444' | 'rgba4444';

	export interface QuantizeOptions {
		format?: Format;
		oneBitAlpha?: boolean | number;
		clearAlpha?: boolean;
		clearAlphaThreshold?: number;
		clearAlphaColor?: number;
	}

	export interface FrameOptions {
		palette?: Palette;
		first?: boolean;
		transparent?: boolean;
		transparentIndex?: number;
		/** Milliseconds; written rounded to hundredths of a second. */
		delay?: number;
		/** -1 plays once, 0 loops forever, n repeats n more times. */
		repeat?: number;
		dispose?: number;
		colorDepth?: number;
	}

	export interface Encoder {
		writeFrame(index: Uint8Array, width: number, height: number, options?: FrameOptions): void;
		writeHeader(): void;
		finish(): void;
		bytes(): Uint8Array;
		bytesView(): Uint8Array;
		reset(): void;
		readonly buffer: ArrayBuffer;
	}

	export function GIFEncoder(options?: { auto?: boolean; initialCapacity?: number }): Encoder;
	export function quantize(
		rgba: Uint8Array | Uint8ClampedArray,
		maxColors: number,
		options?: QuantizeOptions,
	): Palette;
	export function applyPalette(
		rgba: Uint8Array | Uint8ClampedArray,
		palette: Palette,
		format?: Format,
	): Uint8Array;
	export function nearestColorIndex(palette: Palette, pixel: Color): number;
	export default GIFEncoder;
}
