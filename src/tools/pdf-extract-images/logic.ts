/**
 * Find the images in a PDF and save them as files. JPEG and JPEG 2000 images
 * are saved exactly as stored; everything else is decoded here (Deflate, LZW
 * and the other general filters, PNG/TIFF predictors, 1–16 bits per sample,
 * grey, RGB, CMYK, Lab, palettes, spot colours, decode arrays) and saved as
 * PNG, with soft masks, stencil masks and colour-key masks as transparency.
 * Pure — the codecs JavaScript can't easily replace (JPEG, JBIG2, CCITT fax,
 * JPEG 2000) are passed in by the caller.
 */
import {
	PDFArray,
	PDFBool,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString,
	PDFHexString,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { filterChain, integer, undoGeneralFilters, unpredict, type FilterStep } from '~/lib/pdf-images';
import { pages as pageCount } from '~/lib/pdf-pages';
import type { RawImage } from '~/lib/png';
import { crc32 } from '~/lib/zip';

const name = (value: string) => PDFName.of(value);

// ----- Codecs supplied by the caller -----

export interface DecodedSamples {
	width: number;
	height: number;
	/** Samples per pixel. */
	components: number;
	/** 8-bit samples, row by row with no padding. */
	data: Uint8Array;
}

export interface CcittParams {
	K: number;
	EndOfLine: boolean;
	EncodedByteAlign: boolean;
	BlackIs1: boolean;
	Columns: number;
	Rows: number;
}

export interface ImageCodecs {
	/** Decode a JPEG to its stored samples: colour transforms undone, nothing inverted. */
	jpeg(data: Uint8Array, colorTransform?: number): Promise<DecodedSamples>;
	/** Decode JBIG2 data to 1 bit per pixel, rows padded to whole bytes, as the PDF filter outputs it. */
	jbig2(data: Uint8Array, width: number, height: number, globals?: Uint8Array): Promise<Uint8Array>;
	/** Decode CCITT fax data like `jbig2`. */
	ccitt(data: Uint8Array, width: number, height: number, params: CcittParams): Promise<Uint8Array>;
	/** Decode JPEG 2000 to RGBA, at 1 / 2^reduce of its size (for previews). */
	jpx(data: Uint8Array, reduce: number): Promise<DecodedSamples>;
}

// ----- Colour spaces -----

export type ColorSpace =
	| { kind: 'gray' }
	| { kind: 'rgb' }
	| { kind: 'cmyk' }
	/** CIE L*a*b*, mapped from its own white point to sRGB's. */
	| { kind: 'lab'; range: [number, number, number, number] }
	/** A spot colour (Separation, or DeviceN with one colorant): saved as a greyscale plate. */
	| { kind: 'tint' }
	| { kind: 'indexed'; base: ColorSpace; hival: number; lookup: Uint8Array };

const COMPONENTS = { gray: 1, rgb: 3, cmyk: 4, lab: 3, tint: 1, indexed: 1 } as const;
export const componentsOf = (space: ColorSpace) => COMPONENTS[space.kind];

function numbers(obj: PDFObject | undefined, context: PDFContext): number[] | undefined {
	const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
	if (!(value instanceof PDFArray)) return undefined;
	const out = value.asArray().map((item) => {
		const n = item instanceof PDFRef ? context.lookup(item) : item;
		return n instanceof PDFNumber ? n.asNumber() : NaN;
	});
	return out.every(Number.isFinite) ? out : undefined;
}

function bytesOf(obj: PDFObject | undefined, context: PDFContext): Uint8Array | undefined {
	const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
	if (value instanceof PDFString || value instanceof PDFHexString) return value.asBytes();
	if (value instanceof PDFRawStream) {
		const steps = filterChain(value.dict);
		if (!steps) return undefined;
		const { data, rest } = undoGeneralFilters(value, steps);
		return rest.length ? undefined : data;
	}
	return undefined;
}

/** A colour space as this tool converts it, with a label, or a reason it can't. */
export function parseColorSpace(
	context: PDFContext,
	obj: PDFObject | undefined,
	depth = 0,
): { space: ColorSpace; label: string } | { problem: string } {
	const value = obj instanceof PDFRef ? context.lookup(obj) : obj;
	const unsupported = (what: string) => ({ problem: `${what} colour isn't supported` });
	if (depth > 4 || value === undefined) return { problem: 'Unknown colour space' };
	if (value instanceof PDFName) {
		const n = value.decodeText();
		if (n === 'DeviceGray' || n === 'G' || n === 'CalGray') return { space: { kind: 'gray' }, label: 'Grey' };
		if (n === 'DeviceRGB' || n === 'RGB' || n === 'CalRGB') return { space: { kind: 'rgb' }, label: 'RGB' };
		if (n === 'DeviceCMYK' || n === 'CMYK') return { space: { kind: 'cmyk' }, label: 'CMYK' };
		if (n === 'Pattern') return unsupported('Pattern');
		return { problem: `Unknown colour space (${n})` };
	}
	if (!(value instanceof PDFArray) || value.size() === 0) return { problem: 'Unknown colour space' };
	const family = value.lookup(0);
	const familyName = family instanceof PDFName ? family.decodeText() : '';
	switch (familyName) {
		case 'DeviceGray':
		case 'CalGray':
			return { space: { kind: 'gray' }, label: 'Grey' };
		case 'DeviceRGB':
		case 'CalRGB':
			return { space: { kind: 'rgb' }, label: 'RGB' };
		case 'DeviceCMYK':
			return { space: { kind: 'cmyk' }, label: 'CMYK' };
		case 'ICCBased': {
			const profile = value.lookup(1);
			const n = profile instanceof PDFStream ? integer(profile.dict.lookup(name('N'))) : undefined;
			if (n === 1) return { space: { kind: 'gray' }, label: 'Grey (ICC)' };
			if (n === 3) return { space: { kind: 'rgb' }, label: 'RGB (ICC)' };
			if (n === 4) return { space: { kind: 'cmyk' }, label: 'CMYK (ICC)' };
			const alternate = profile instanceof PDFStream ? profile.dict.get(name('Alternate')) : undefined;
			return alternate
				? parseColorSpace(context, alternate, depth + 1)
				: { problem: 'Unknown ICC colour space' };
		}
		case 'Lab': {
			const params = value.lookup(1);
			const dict = params instanceof PDFDict ? params : undefined;
			const range = numbers(dict?.get(name('Range')), context) ?? [-100, 100, -100, 100];
			if (range.length !== 4) return { problem: 'Unreadable Lab colour space' };
			return { space: { kind: 'lab', range: range as [number, number, number, number] }, label: 'Lab' };
		}
		case 'Separation':
			return { space: { kind: 'tint' }, label: 'Spot colour' };
		case 'DeviceN': {
			const names = value.lookup(1);
			if (names instanceof PDFArray && names.size() === 1)
				return { space: { kind: 'tint' }, label: 'Spot colour' };
			return unsupported('Multi-ink (DeviceN)');
		}
		case 'Indexed':
		case 'I': {
			const base = parseColorSpace(context, value.get(1), depth + 1);
			if ('problem' in base) return base;
			if (base.space.kind === 'indexed') return { problem: 'Unreadable palette' };
			const hival = integer(value.lookup(2));
			const lookup = bytesOf(value.get(3), context);
			if (hival === undefined || hival < 0 || hival > 255 || !lookup)
				return { problem: 'Unreadable palette' };
			const needed = (hival + 1) * componentsOf(base.space);
			// Short tables are padded with zeros, as viewers do.
			const table =
				lookup.length >= needed ? lookup : new Uint8Array(needed).fill(0).map((_, i) => lookup[i] ?? 0);
			return {
				space: { kind: 'indexed', base: base.space, hival, lookup: table },
				label: `Palette (${base.label.replace(/ \(ICC\)$/, '')})`,
			};
		}
		case 'Pattern':
			return unsupported('Pattern');
		default:
			return { problem: `Unknown colour space (${familyName || '?'})` };
	}
}

/** The default decode range of each component. */
function defaultDecode(space: ColorSpace | undefined, bits: number): number[] {
	if (!space) return [0, 1];
	switch (space.kind) {
		case 'indexed':
			return [0, (1 << bits) - 1];
		case 'lab':
			return [0, 100, ...space.range];
		default:
			return Array.from({ length: componentsOf(space) }, () => [0, 1]).flat();
	}
}

const clamp255 = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Lab → sRGB (0–255). Lab is relative to its white point, which becomes sRGB's white (D65). */
function labToRgb(l: number, a: number, b: number, out: number[]): void {
	const fy = (l + 16) / 116;
	const fx = fy + a / 500;
	const fz = fy - b / 200;
	const g = (t: number) => (t >= 6 / 29 ? t * t * t : (108 / 841) * (t - 4 / 29));
	const x = g(fx) * 0.9505;
	const y = g(fy);
	const z = g(fz) * 1.089;
	const lin = [
		3.2406 * x - 1.5372 * y - 0.4986 * z,
		-0.9689 * x + 1.8758 * y + 0.0415 * z,
		0.0557 * x - 0.204 * y + 1.057 * z,
	];
	for (let i = 0; i < 3; i++) {
		const c = Math.max(0, Math.min(1, lin[i]!));
		out[i] = clamp255(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
	}
}

/** RGB (0–255) for a colour given as decoded component values, or grey in out[0] for grey spaces. */
function convert(space: ColorSpace, v: ArrayLike<number>, out: number[]): void {
	switch (space.kind) {
		case 'gray':
			out[0] = clamp255(v[0]! * 255);
			return;
		case 'tint':
			out[0] = clamp255((1 - v[0]!) * 255);
			return;
		case 'rgb':
			out[0] = clamp255(v[0]! * 255);
			out[1] = clamp255(v[1]! * 255);
			out[2] = clamp255(v[2]! * 255);
			return;
		case 'cmyk': {
			const k = 1 - v[3]!;
			out[0] = clamp255(255 * (1 - v[0]!) * k);
			out[1] = clamp255(255 * (1 - v[1]!) * k);
			out[2] = clamp255(255 * (1 - v[2]!) * k);
			return;
		}
		case 'lab':
			labToRgb(v[0]!, v[1]!, v[2]!, out);
			return;
		case 'indexed':
			throw new Error('Palettes are converted through their table.');
	}
}

/** Whether the space's pixels come out as one grey channel (else RGB). */
const isGrey = (space: ColorSpace) => space.kind === 'gray' || space.kind === 'tint';

/** Every palette entry as RGB, or as grey for grey bases. */
function paletteColors(space: Extract<ColorSpace, { kind: 'indexed' }>): Uint8Array {
	const { base, hival, lookup } = space;
	const n = componentsOf(base);
	const grey = isGrey(base);
	const out = new Uint8Array((hival + 1) * (grey ? 1 : 3));
	const ranges = defaultDecode(base, 8);
	const values = new Array<number>(n);
	const rgb = [0, 0, 0];
	for (let i = 0; i <= hival; i++) {
		for (let c = 0; c < n; c++) {
			const [min, max] = [ranges[c * 2]!, ranges[c * 2 + 1]!];
			values[c] = min + (lookup[i * n + c]! * (max - min)) / 255;
		}
		convert(base, values, rgb);
		if (grey) out[i] = rgb[0]!;
		else out.set(rgb, i * 3);
	}
	return out;
}

// ----- What's in the file -----

export type OutputFormat = 'jpg' | 'jp2' | 'j2k' | 'png';

export interface PdfImage {
	/** Position in the list. */
	id: number;
	ref: PDFRef;
	/** Pages it appears on, 0-based; the first is where it is listed. */
	pages: number[];
	width: number;
	height: number;
	bitsPerComponent: number;
	/** e.g. "RGB", "CMYK", "Palette (RGB)", "Black and white". */
	colorSpace: string;
	/** How it is stored: "JPEG", "JPEG 2000", "JBIG2", "CCITT fax", "Deflate"… */
	encoding: string;
	/** Bytes the image's own data takes in the PDF. */
	bytes: number;
	/** The file it is saved as. */
	output: OutputFormat;
	/** It has a soft mask, mask or is itself a stencil mask. */
	transparency: boolean;
	/** Something the user should know about the saved file. */
	note?: string;
	/** Why it can't be saved, when it can't. */
	problem?: string;
	/** Other copies of the same picture in the file, not listed separately. */
	copies: number;
}

export interface ImageScan {
	images: PdfImage[];
	/** Image objects that were identical to one listed. */
	duplicates: number;
	pageCount: number;
}

const ENCODINGS: Record<string, string> = {
	DCTDecode: 'JPEG',
	JPXDecode: 'JPEG 2000',
	JBIG2Decode: 'JBIG2',
	CCITTFaxDecode: 'CCITT fax',
	FlateDecode: 'Deflate',
	LZWDecode: 'LZW',
	RunLengthDecode: 'Run length',
	ASCII85Decode: 'ASCII85',
	ASCIIHexDecode: 'ASCII hex',
};

function isTrue(obj: PDFObject | undefined): boolean {
	return obj === PDFBool.True;
}

function jpxKind(data: Uint8Array): 'jp2' | 'j2k' {
	return data[0] === 0xff && data[1] === 0x4f ? 'j2k' : 'jp2';
}

/** Everything needed to list and decode one image XObject. */
export interface ImageInfo {
	width: number;
	height: number;
	bits: number;
	isMask: boolean;
	/** Undefined for stencil masks and for JPEG 2000 images that carry their own colour space. */
	space?: ColorSpace;
	label: string;
	decode?: number[];
	steps: FilterStep[];
	/** The image codec at the end of the chain, if any. */
	codec?: string;
	problem?: string;
}

/** Read an image dictionary. Masks (`isSoftMask`) are grey even when they don't say so. */
export function imageInfo(stream: PDFRawStream, isSoftMask = false): ImageInfo {
	const { dict } = stream;
	const { context } = dict;
	const width = integer(dict.lookup(name('Width'))) ?? 0;
	const height = integer(dict.lookup(name('Height'))) ?? 0;
	const isMask = isTrue(dict.lookup(name('ImageMask')));
	const steps = filterChain(dict);
	const codecSteps = (steps ?? []).filter(
		(s) =>
			!['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'].includes(s.filter),
	);
	const codec = codecSteps.at(-1)?.filter;
	let bits = isMask ? 1 : (integer(dict.lookup(name('BitsPerComponent'))) ?? 0);
	if (codec === 'JBIG2Decode' || codec === 'CCITTFaxDecode') bits = 1;
	if (codec === 'JPXDecode' && !bits) bits = 8;
	const decode = numbers(dict.get(name('Decode')), context);
	const info: ImageInfo = { width, height, bits, isMask, label: '', decode, steps: steps ?? [], codec };

	if (!steps) info.problem = 'Unreadable image data';
	else if (codecSteps.length > 1 || (codec && steps.at(-1)?.filter !== codec))
		info.problem = 'Unusual compression';
	else if (codec && !ENCODINGS[codec]) info.problem = `Unknown compression (${codec})`;
	if (!(width > 0 && height > 0)) info.problem ??= 'No size';
	if (![1, 2, 4, 8, 16].includes(bits)) info.problem ??= 'Unusual bit depth';

	if (isMask) {
		info.label = 'Stencil mask';
	} else if (codec === 'JPXDecode' && !dict.has(name('ColorSpace'))) {
		info.label = 'Colour (JPEG 2000)';
	} else if (isSoftMask && !dict.has(name('ColorSpace'))) {
		info.space = { kind: 'gray' };
		info.label = 'Grey';
	} else {
		const parsed = parseColorSpace(context, dict.get(name('ColorSpace')));
		if ('problem' in parsed) {
			info.problem ??= parsed.problem;
			info.label = parsed.problem.replace(/ colour isn't supported$/, '');
		} else {
			info.space = parsed.space;
			info.label = parsed.space.kind === 'gray' && bits === 1 ? 'Black and white' : parsed.label;
			if (parsed.space.kind === 'indexed' && bits === 16) info.problem ??= 'Unusual bit depth';
		}
	}
	if (info.decode && info.decode.length < defaultDecode(info.space, bits).length) info.decode = undefined;
	return info;
}

function isDefaultDecode(info: ImageInfo): boolean {
	if (!info.decode) return true;
	const normal = defaultDecode(info.space, info.bits);
	return info.decode.slice(0, normal.length).every((v, i) => v === normal[i]);
}

/** Whether a JPEG can be saved as it is and look the same as in the PDF. */
function keepsJpeg(stream: PDFRawStream, info: ImageInfo): boolean {
	if (info.codec !== 'DCTDecode' || !info.space) return false;
	if (info.space.kind !== 'gray' && info.space.kind !== 'rgb') return false;
	if (!isDefaultDecode(info)) return false;
	// ColorTransform changes how the JPEG's colours are stored; other programs would guess wrong.
	return !info.steps.at(-1)?.parms?.has(name('ColorTransform')) && stream.contents.length > 0;
}

function describe(ref: PDFRef, stream: PDFRawStream, pageIndex: number, id: number): PdfImage {
	const info = imageInfo(stream);
	const { dict } = stream;
	const smask = dict.lookup(name('SMask'));
	const mask = dict.lookup(name('Mask'));
	const transparency =
		info.isMask || smask instanceof PDFStream || mask instanceof PDFStream || mask instanceof PDFArray;
	const generalOnly = info.steps
		.filter((s) => ENCODINGS[s.filter] && !info.codec)
		.map((s) => ENCODINGS[s.filter]);
	const encoding = info.codec ? ENCODINGS[info.codec]! : (generalOnly[0] ?? 'Uncompressed');
	const image: PdfImage = {
		id,
		ref,
		pages: [pageIndex],
		width: info.width,
		height: info.height,
		bitsPerComponent: info.bits,
		colorSpace: info.label,
		encoding,
		bytes: stream.contents.length,
		output: 'png',
		transparency,
		copies: 0,
	};
	if (info.codec === 'JPXDecode') {
		// JPEG 2000 is saved as stored. Undo any general filters in front of it first.
		image.output = info.steps.length === 1 ? jpxKind(stream.contents) : 'jp2';
		if (transparency) image.note = "Transparency from the PDF isn't included in the saved file.";
	} else if (keepsJpeg(stream, info) && info.steps.length === 1) {
		image.output = 'jpg';
		if (transparency) image.note = "Transparency isn't included: JPEG files can't store it.";
	} else if (info.problem) {
		image.problem = info.problem;
	} else if (info.codec === 'DCTDecode') {
		image.note =
			info.space?.kind === 'cmyk'
				? 'CMYK photo, saved as an RGB PNG so it shows the same colours everywhere.'
				: 'Saved as PNG so it shows the same colours as in the PDF.';
	}
	if (info.space?.kind === 'tint') image.note = 'Spot colour, saved as a greyscale image.';
	if (info.bits === 16 && image.output === 'png') image.note = '16 bits per sample, saved at 8 bits.';
	return image;
}

/** A key that is equal for images with the same pixels and settings. */
function contentKey(context: PDFContext, stream: PDFRawStream): string {
	const { dict } = stream;
	const parts: (string | number)[] = [stream.contents.length, crc32(stream.contents)];
	for (const key of [
		'Width',
		'Height',
		'BitsPerComponent',
		'ColorSpace',
		'Decode',
		'Filter',
		'DecodeParms',
		'ImageMask',
		'Mask',
	]) {
		const value = dict.lookup(name(key));
		parts.push(value === undefined ? '' : value.toString());
	}
	const smask = dict.lookup(name('SMask'));
	if (smask instanceof PDFRawStream) parts.push(contentKey(context, smask));
	return parts.join('|');
}

/** Image XObjects drawn by some resources, following forms, patterns and annotation appearances. */
function collectImages(
	context: PDFContext,
	resources: PDFObject | undefined,
	found: (ref: PDFRef, stream: PDFRawStream) => void,
	seen: Set<string>,
): void {
	const res = resources instanceof PDFRef ? context.lookup(resources) : resources;
	if (!(res instanceof PDFDict)) return;
	for (const key of ['XObject', 'Pattern']) {
		const group = res.lookup(name(key));
		if (!(group instanceof PDFDict)) continue;
		for (const [, value] of group.entries()) {
			if (!(value instanceof PDFRef) || seen.has(value.tag)) continue;
			seen.add(value.tag);
			const target = context.lookup(value);
			if (!(target instanceof PDFStream)) continue;
			const subtype = target.dict.lookup(name('Subtype'));
			if (subtype === name('Image') && target instanceof PDFRawStream) found(value, target);
			else collectImages(context, target.dict.get(name('Resources')), found, seen);
		}
	}
}

function appearanceStreams(context: PDFContext, annot: PDFDict): PDFStream[] {
	const ap = annot.lookup(name('AP'));
	if (!(ap instanceof PDFDict)) return [];
	const out: PDFStream[] = [];
	for (const [, value] of ap.entries()) {
		const target = value instanceof PDFRef ? context.lookup(value) : value;
		if (target instanceof PDFStream) out.push(target);
		else if (target instanceof PDFDict)
			for (const [, state] of target.entries()) {
				const stream = state instanceof PDFRef ? context.lookup(state) : state;
				if (stream instanceof PDFStream) out.push(stream);
			}
	}
	return out;
}

/** Every image in the document, in page order, identical copies merged. */
export function findImages(doc: PDFDocument): ImageScan {
	const { context } = doc;
	const byRef = new Map<string, PdfImage>();
	const byContent = new Map<string, PdfImage>();
	const images: PdfImage[] = [];
	let duplicates = 0;
	const pageList = doc.getPages();
	pageList.forEach((page, pageIndex) => {
		const seen = new Set<string>();
		const found = (ref: PDFRef, stream: PDFRawStream) => {
			const known = byRef.get(ref.tag);
			if (known) {
				if (!known.pages.includes(pageIndex)) known.pages.push(pageIndex);
				return;
			}
			const key = contentKey(context, stream);
			const same = byContent.get(key);
			if (same) {
				same.copies++;
				duplicates++;
				byRef.set(ref.tag, same);
				if (!same.pages.includes(pageIndex)) same.pages.push(pageIndex);
				return;
			}
			const image = describe(ref, stream, pageIndex, images.length);
			images.push(image);
			byRef.set(ref.tag, image);
			byContent.set(key, image);
		};
		collectImages(context, page.node.Resources(), found, seen);
		const annots = page.node.lookup(name('Annots'));
		if (annots instanceof PDFArray)
			for (const item of annots.asArray()) {
				const annot = item instanceof PDFRef ? context.lookup(item) : item;
				if (!(annot instanceof PDFDict)) continue;
				for (const stream of appearanceStreams(context, annot))
					collectImages(context, stream.dict.get(name('Resources')), found, seen);
			}
	});
	return { images, duplicates, pageCount: pageList.length };
}

/** The images at least `minSize` pixels on both sides. */
export function bigEnough(images: PdfImage[], minSize: number): PdfImage[] {
	return images.filter((image) => image.width >= minSize && image.height >= minSize);
}

// ----- Decoding -----

/** Samples as stored: rows padded to whole bytes, `bits` per sample, `components` per pixel. */
interface Samples {
	data: Uint8Array;
	bits: number;
	components: number;
	width: number;
	height: number;
}

const rowBytes = (s: Pick<Samples, 'width' | 'bits' | 'components'>) =>
	Math.ceil((s.width * s.bits * s.components) / 8);

/** Unpack one row of samples into `out`. */
function unpackRow(s: Samples, y: number, out: Uint16Array): void {
	const start = y * rowBytes(s);
	const count = s.width * s.components;
	const { data, bits } = s;
	if (bits === 8) {
		for (let i = 0; i < count; i++) out[i] = data[start + i] ?? 0;
	} else if (bits === 16) {
		for (let i = 0; i < count; i++)
			out[i] = ((data[start + i * 2] ?? 0) << 8) | (data[start + i * 2 + 1] ?? 0);
	} else {
		const mask = (1 << bits) - 1;
		for (let i = 0; i < count; i++) {
			const bit = i * bits;
			out[i] = ((data[start + (bit >> 3)] ?? 0) >> (8 - bits - (bit & 7))) & mask;
		}
	}
}

/** The stored samples of an image, every filter and predictor undone. */
async function readSamples(stream: PDFRawStream, info: ImageInfo, codecs: ImageCodecs): Promise<Samples> {
	const { width, height } = info;
	const { data, rest } = undoGeneralFilters(stream, info.steps);
	const components = info.isMask ? 1 : info.space ? componentsOf(info.space) : 1;
	switch (info.codec) {
		case undefined: {
			const parms = info.steps.at(-1)?.parms;
			const predictor = integer(parms?.lookup(name('Predictor')), 1)!;
			if (predictor <= 1) return { data, bits: info.bits, components, width, height };
			const colors = integer(parms?.lookup(name('Colors')), 1)!;
			const bpc = integer(parms?.lookup(name('BitsPerComponent')), 8)!;
			const columns = integer(parms?.lookup(name('Columns')), 1)!;
			const out = unpredict(data, predictor, colors, columns, bpc);
			if (!out) throw new Error('Unusual predictor');
			return { data: out, bits: info.bits, components, width, height };
		}
		case 'DCTDecode': {
			const transform = integer(rest[0]?.parms?.lookup(name('ColorTransform')));
			const jpeg = await codecs.jpeg(data, transform);
			if (jpeg.components !== components) throw new Error("The JPEG's colours don't match the PDF");
			return { data: jpeg.data, bits: 8, components, width: jpeg.width, height: jpeg.height };
		}
		case 'JBIG2Decode': {
			const globalsRef = rest[0]?.parms?.get(name('JBIG2Globals'));
			const globals = globalsRef ? bytesOf(globalsRef, stream.dict.context) : undefined;
			const out = await codecs.jbig2(data, width, height, globals);
			return { data: out, bits: 1, components: 1, width, height };
		}
		case 'CCITTFaxDecode': {
			const parms = rest[0]?.parms;
			const flag = (key: string, fallback = false) => {
				const v = parms?.lookup(name(key));
				return v instanceof PDFBool ? v.asBoolean() : fallback;
			};
			const out = await codecs.ccitt(data, width, height, {
				K: integer(parms?.lookup(name('K')), 0)!,
				EndOfLine: flag('EndOfLine'),
				EncodedByteAlign: flag('EncodedByteAlign'),
				BlackIs1: flag('BlackIs1'),
				Columns: integer(parms?.lookup(name('Columns')), 1728)!,
				Rows: integer(parms?.lookup(name('Rows')), 0)!,
			});
			return { data: out, bits: 1, components: 1, width, height };
		}
		default:
			throw new Error(`${ENCODINGS[info.codec!] ?? info.codec} images can't be decoded here`);
	}
}

/** Samples → 8-bit grey or RGB pixels, with alpha from a stencil mask or colour key. */
function toPixels(s: Samples, info: ImageInfo, colorKey?: number[]): RawImage {
	const { width, height } = s;
	const maxValue = (1 << s.bits) - 1;
	const row = new Uint16Array(width * s.components);

	if (info.isMask || !info.space) {
		// Stencil mask: sample 0 paints (unless Decode is [1 0]); painted areas are black.
		const paintOn = info.decode && info.decode[0] === 1 ? 1 : 0;
		const out = new Uint8Array(width * height * 2);
		for (let y = 0; y < height; y++) {
			unpackRow(s, y, row);
			for (let x = 0; x < width; x++) out[(y * width + x) * 2 + 1] = row[x] === paintOn ? 255 : 0;
		}
		return { width, height, channels: 2, data: out };
	}

	const space = info.space;
	const decode = info.decode ?? defaultDecode(space, s.bits);
	const grey = space.kind === 'indexed' ? isGrey(space.base) : isGrey(space);
	const channels = ((grey ? 1 : 3) + (colorKey ? 1 : 0)) as 1 | 2 | 3 | 4;
	const out = new Uint8Array(width * height * channels);
	const n = s.components;
	const color = grey ? 1 : 3;

	if (space.kind === 'indexed') {
		const palette = paletteColors(space);
		const [dmin, dmax] = [decode[0]!, decode[1]!];
		const lut = new Uint16Array(maxValue + 1);
		for (let v = 0; v <= maxValue; v++)
			lut[v] = Math.max(0, Math.min(space.hival, Math.round(dmin + (v * (dmax - dmin)) / maxValue)));
		for (let y = 0; y < height; y++) {
			unpackRow(s, y, row);
			for (let x = 0; x < width; x++) {
				const at = (y * width + x) * channels;
				const index = lut[row[x]!]!;
				for (let c = 0; c < color; c++) out[at + c] = palette[index * color + c]!;
				if (colorKey) out[at + color] = row[x]! >= colorKey[0]! && row[x]! <= colorKey[1]! ? 0 : 255;
			}
		}
		return { width, height, channels, data: out };
	}

	// Plain 8-bit grey or RGB: the samples are the pixels.
	if ((space.kind === 'gray' || space.kind === 'rgb') && s.bits === 8 && !colorKey && isDefaultDecode(info)) {
		const stride = rowBytes(s);
		for (let y = 0; y < height; y++)
			out.set(s.data.subarray(y * stride, y * stride + width * n), y * width * n);
		return { width, height, channels, data: out };
	}

	// Each component's decoded value for every possible sample.
	const luts = Array.from({ length: n }, (_, c) => {
		const [min, max] = [decode[c * 2]!, decode[c * 2 + 1]!];
		const lut = new Float32Array(maxValue + 1);
		for (let v = 0; v <= maxValue; v++) lut[v] = min + (v * (max - min)) / maxValue;
		return lut;
	});
	const values = new Float32Array(n);
	const rgb = [0, 0, 0];
	for (let y = 0; y < height; y++) {
		unpackRow(s, y, row);
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * channels;
			for (let c = 0; c < n; c++) values[c] = luts[c]![row[x * n + c]!]!;
			convert(space, values, rgb);
			for (let c = 0; c < color; c++) out[at + c] = rgb[c]!;
			if (colorKey) {
				let masked = true;
				for (let c = 0; c < n && masked; c++) {
					const v = row[x * n + c]!;
					masked = v >= colorKey[c * 2]! && v <= colorKey[c * 2 + 1]!;
				}
				out[at + color] = masked ? 0 : 255;
			}
		}
	}
	return { width, height, channels, data: out };
}

/** Resize a one-channel image (nearest for stencils, bilinear for soft masks). */
function resample(
	data: Uint8Array,
	w: number,
	h: number,
	width: number,
	height: number,
	smooth: boolean,
): Uint8Array {
	if (w === width && h === height) return data;
	const out = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		const sy = smooth ? Math.max(0, ((y + 0.5) * h) / height - 0.5) : Math.floor(((y + 0.5) * h) / height);
		const y0 = Math.min(h - 1, Math.floor(sy));
		const y1 = Math.min(h - 1, y0 + 1);
		const fy = sy - y0;
		for (let x = 0; x < width; x++) {
			const sx = smooth ? Math.max(0, ((x + 0.5) * w) / width - 0.5) : Math.floor(((x + 0.5) * w) / width);
			const x0 = Math.min(w - 1, Math.floor(sx));
			if (!smooth) {
				out[y * width + x] = data[y0 * w + x0]!;
				continue;
			}
			const x1 = Math.min(w - 1, x0 + 1);
			const fx = sx - x0;
			const top = data[y0 * w + x0]! * (1 - fx) + data[y0 * w + x1]! * fx;
			const bottom = data[y1 * w + x0]! * (1 - fx) + data[y1 * w + x1]! * fx;
			out[y * width + x] = Math.round(top * (1 - fy) + bottom * fy);
		}
	}
	return out;
}

/** One channel of an image (0 grey/first colour, or the last: alpha). */
function channel(image: RawImage, index: number): Uint8Array {
	const out = new Uint8Array(image.width * image.height);
	for (let p = 0; p < out.length; p++) out[p] = image.data[p * image.channels + index]!;
	return out;
}

/** Add an alpha channel (or combine with the existing one). */
function withAlpha(image: RawImage, alpha: Uint8Array, matte?: number[]): RawImage {
	const color = image.channels === 2 || image.channels === 4 ? image.channels - 1 : image.channels;
	const had = color !== image.channels;
	const channels = (color + 1) as 2 | 4;
	const out = new Uint8Array(image.width * image.height * channels);
	for (let p = 0; p < alpha.length; p++) {
		const a = alpha[p]!;
		for (let c = 0; c < color; c++) {
			let v = image.data[p * image.channels + c]!;
			// Colours pre-blended with a matte colour are un-blended (PDF 2.0 §11.6.5.3).
			if (matte && a > 0 && a < 255) v = clamp255(matte[c]! + ((v - matte[c]!) * 255) / a);
			out[p * channels + c] = v;
		}
		const own = had ? image.data[p * image.channels + color]! : 255;
		out[p * channels + color] = Math.round((own * a) / 255);
	}
	return { width: image.width, height: image.height, channels, data: out };
}

async function decodeStream(
	stream: PDFRawStream,
	codecs: ImageCodecs,
	depth: number,
	previewSize = 0,
): Promise<RawImage> {
	const info = imageInfo(stream, depth > 0);
	if (info.problem) throw new Error(info.problem);
	if (info.codec === 'JPXDecode') {
		// JPEG 2000 can decode at a fraction of its size, which is all a preview needs.
		const longest = Math.max(info.width, info.height);
		const reduce = previewSize ? Math.max(0, Math.min(5, Math.floor(Math.log2(longest / previewSize)))) : 0;
		const jpx = await codecs.jpx(undoGeneralFilters(stream, info.steps).data, reduce);
		return { width: jpx.width, height: jpx.height, channels: 4, data: jpx.data };
	}
	const { dict } = stream;
	const context = dict.context;
	const samples = await readSamples(stream, info, codecs);
	const needed = rowBytes(samples) * samples.height;
	if (samples.data.length < needed) {
		// Damaged or short data: pad with zeros, as viewers do.
		const padded = new Uint8Array(needed);
		padded.set(samples.data.subarray(0, needed));
		samples.data = padded;
	}
	const maskValue = dict.lookup(name('Mask'));
	const colorKey = maskValue instanceof PDFArray ? numbers(maskValue, context) : undefined;
	let image = toPixels(
		samples,
		info,
		colorKey && colorKey.length >= samples.components * 2 ? colorKey : undefined,
	);
	if (depth > 0) return image;

	const smask = dict.lookup(name('SMask'));
	if (smask instanceof PDFRawStream) {
		const soft = await decodeStream(smask, codecs, depth + 1);
		const alpha = resample(channel(soft, 0), soft.width, soft.height, image.width, image.height, true);
		const matteValues = numbers(smask.dict.get(name('Matte')), context);
		let matte: number[] | undefined;
		if (matteValues && info.space && info.space.kind !== 'indexed') {
			const rgb = [0, 0, 0];
			convert(info.space, matteValues, rgb);
			matte = isGrey(info.space) ? [rgb[0]!] : rgb;
		}
		image = withAlpha(image, alpha, matte);
	} else if (maskValue instanceof PDFRawStream) {
		// Read like a stencil: where the stencil would paint, the image shows.
		const stencil = await decodeStream(maskValue, codecs, depth + 1);
		const alpha = resample(
			channel(stencil, 1),
			stencil.width,
			stencil.height,
			image.width,
			image.height,
			false,
		);
		image = withAlpha(image, alpha);
	}
	return image;
}

/**
 * An image's pixels as the PDF shows them, transparency included. With
 * `previewSize`, JPEG 2000 images may come back smaller (at least that size).
 */
export async function decodeImage(
	doc: PDFDocument,
	image: PdfImage,
	codecs: ImageCodecs,
	previewSize = 0,
): Promise<RawImage> {
	const stream = doc.context.lookup(image.ref);
	if (!(stream instanceof PDFRawStream)) throw new Error('The image is missing from the file.');
	return decodeStream(stream, codecs, 0, previewSize);
}

/** The bytes of a JPEG or JPEG 2000 image as stored (general filters in front of it undone). */
export function storedBytes(doc: PDFDocument, image: PdfImage): Uint8Array {
	const stream = doc.context.lookup(image.ref);
	if (!(stream instanceof PDFRawStream)) throw new Error('The image is missing from the file.');
	const steps = filterChain(stream.dict);
	if (!steps) throw new Error('Unreadable image data');
	return undoGeneralFilters(stream, steps).data;
}

export const MIME: Record<OutputFormat, string> = {
	jpg: 'image/jpeg',
	jp2: 'image/jp2',
	j2k: 'image/x-jp2-codestream',
	png: 'image/png',
};

/** The file an image is saved as: "report-p3-2.png". */
export function imageFileName(base: string, image: PdfImage, indexOnPage: number): string {
	const ext = image.output === 'jpg' ? 'jpg' : image.output;
	return `${base}-p${image.pages[0]! + 1}-${indexOnPage + 1}.${ext}`;
}

/** File names for every image, numbered within each page. */
export function fileNames(base: string, images: PdfImage[]): string[] {
	const counts = new Map<number, number>();
	return images.map((image) => {
		const page = image.pages[0]!;
		const n = counts.get(page) ?? 0;
		counts.set(page, n + 1);
		return imageFileName(base, image, n);
	});
}

/** The image as a file: stored bytes for JPEG and JPEG 2000, a PNG otherwise. */
export async function extractImage(
	doc: PDFDocument,
	image: PdfImage,
	codecs: ImageCodecs,
	encodePng: (image: RawImage) => Promise<Uint8Array>,
): Promise<Uint8Array> {
	if (image.problem) throw new Error(image.problem);
	if (image.output !== 'png') return storedBytes(doc, image);
	return encodePng(await decodeImage(doc, image, codecs));
}

/** A small RGBA copy of an image (box-filtered), for previews. */
export function thumbnail(
	image: RawImage,
	size: number,
): { width: number; height: number; data: Uint8ClampedArray } {
	const scale = Math.min(1, size / Math.max(image.width, image.height));
	const width = Math.max(1, Math.round(image.width * scale));
	const height = Math.max(1, Math.round(image.height * scale));
	const out = new Uint8ClampedArray(width * height * 4);
	const { channels, data } = image;
	const grey = channels <= 2;
	const hasAlpha = channels === 2 || channels === 4;
	for (let y = 0; y < height; y++) {
		const y0 = Math.floor((y * image.height) / height);
		const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
		for (let x = 0; x < width; x++) {
			const x0 = Math.floor((x * image.width) / width);
			const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			let n = 0;
			// Sample at most 8 × 8 source pixels per preview pixel: plenty for a thumbnail.
			const stepY = Math.max(1, Math.floor((y1 - y0) / 8));
			const stepX = Math.max(1, Math.floor((x1 - x0) / 8));
			for (let sy = y0; sy < y1; sy += stepY)
				for (let sx = x0; sx < x1; sx += stepX) {
					const i = (sy * image.width + sx) * channels;
					const alpha = hasAlpha ? data[i + channels - 1]! : 255;
					r += data[i]! * alpha;
					g += data[grey ? i : i + 1]! * alpha;
					b += data[grey ? i : i + 2]! * alpha;
					a += alpha;
					n++;
				}
			const at = (y * width + x) * 4;
			if (a) {
				out[at] = r / a;
				out[at + 1] = g / a;
				out[at + 2] = b / a;
			}
			out[at + 3] = a / n;
		}
	}
	return { width, height, data: out };
}

/** e.g. "14 images on 6 pages · 3 duplicates left out". */
export function describeScan(scan: ImageScan, shown: PdfImage[]): string {
	if (!scan.images.length) return `No images found in this PDF (${pageCount(scan.pageCount)}).`;
	const onPages = new Set(shown.map((image) => image.pages[0])).size;
	const count = `${shown.length} image${shown.length === 1 ? '' : 's'}`;
	const parts = [
		shown.length ? `${count} on ${onPages} page${onPages === 1 ? '' : 's'}` : 'No images at this size',
	];
	const hidden = scan.images.length - shown.length;
	if (hidden) parts.push(`${hidden} smaller one${hidden === 1 ? '' : 's'} hidden`);
	if (scan.duplicates) parts.push(`${scan.duplicates} duplicate${scan.duplicates === 1 ? '' : 's'} left out`);
	return parts.join(' · ');
}
