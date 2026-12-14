/**
 * Make PDFs smaller without touching text or drawings: merge duplicate data,
 * recompress streams losslessly, drop hidden extras and, if asked, shrink
 * images to the resolution they are shown at. Pure — images are decoded and
 * encoded by an `ImageCodec` the caller passes in (the browser's canvas on the
 * page, a stand-in in tests).
 */
import {
	decodePDFRawStream,
	PDFArray,
	PDFBool,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRawStream,
	PDFRef,
	PDFStream,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { forEachDict, loadPdf, pruneUnreachable, removeXmpAndPieceInfo } from '~/lib/pdf';
import { drawnSizes, type DrawnSize } from './scan';

// ----- Options -----

export type Level = 'lossless' | 'high' | 'recommended' | 'smallest';

export interface CompressOptions {
	/** Re-encode images. When false, images are kept exactly as they are. */
	images: boolean;
	/** Most pixels per inch to keep in images, at the size they're shown; 0 keeps every pixel. */
	dpi: number;
	/** JPEG quality for re-encoded photos, 1–100. */
	quality: number;
	/** Remove XMP metadata, page thumbnails and private application data. */
	removeExtras: boolean;
}

export const LEVELS: Record<
	Level,
	{ label: string; hint: string; images: boolean; dpi: number; quality: number }
> = {
	lossless: {
		label: 'Lossless',
		hint: 'Keeps every image exactly as it is: only duplicate and wasted data is removed.',
		images: false,
		dpi: 0,
		quality: 85,
	},
	high: {
		label: 'High quality',
		hint: 'Images at up to 300 dpi, high JPEG quality: good for printing.',
		images: true,
		dpi: 300,
		quality: 85,
	},
	recommended: {
		label: 'Recommended',
		hint: 'Images at up to 150 dpi: sharp on screen and fine for most printing.',
		images: true,
		dpi: 150,
		quality: 75,
	},
	smallest: {
		label: 'Smallest',
		hint: 'Images at up to 96 dpi and lower JPEG quality: for email and the web.',
		images: true,
		dpi: 96,
		quality: 60,
	},
};

/** Resolutions offered for images (0 = keep every pixel). */
export const RESOLUTIONS = [72, 96, 120, 150, 200, 300, 0] as const;

/** Images are only resized when they have at least this many times more pixels per inch than asked. */
export const RESIZE_THRESHOLD = 1.25;

/** A re-encoded image replaces the original only if it is at least this much smaller. */
const MIN_SAVING = 0.9;

export function checkOptions(options: CompressOptions): string | undefined {
	if (!options.images) return undefined;
	if (!Number.isInteger(options.dpi) || options.dpi < 0 || options.dpi > 1200)
		return 'Choose an image resolution from 1 to 1200 dpi.';
	if (!Number.isInteger(options.quality) || options.quality < 1 || options.quality > 100)
		return 'Choose a JPEG quality from 1 to 100.';
	return undefined;
}

// ----- Image codec -----

export interface Bitmap {
	readonly width: number;
	readonly height: number;
}

/** Decodes, resizes and encodes images. */
export interface ImageCodec<B extends Bitmap = Bitmap> {
	/** Decode a JPEG, scaled to `width` × `height`. Null if it can't be read. */
	decodeJpeg(bytes: Uint8Array, width: number, height: number): Promise<B | null>;
	/** An image from RGBA pixels (`sourceWidth` × `sourceHeight`), scaled to `width` × `height`. */
	fromPixels(
		rgba: Uint8ClampedArray,
		sourceWidth: number,
		sourceHeight: number,
		width: number,
		height: number,
	): Promise<B>;
	/** Encode as an RGB JPEG at `quality` (1–100). */
	encodeJpeg(image: B, quality: number): Promise<Uint8Array>;
	/** The image's RGBA pixels. */
	pixels(image: B): Promise<Uint8ClampedArray>;
	/** Free the image's memory. */
	release(image: B): void;
}

// ----- What takes up space -----

export interface Breakdown {
	/** File size in bytes. */
	total: number;
	images: { count: number; bytes: number };
	fonts: { count: number; bytes: number };
	/** Page content and reusable drawings (form XObjects). */
	content: number;
	/** XMP metadata and page thumbnails. */
	extras: number;
	/** Everything else: the file's structure, bookmarks, attachments… */
	other: number;
	/** Images this tool could re-encode. */
	compressible: number;
	/** The file is digitally signed (compressing breaks the signature). */
	signed: boolean;
}

const name = (value: string) => PDFName.of(value);

/** Tags of the streams that hold embedded font programs. */
function fontFiles(context: PDFContext): Set<string> {
	const tags = new Set<string>();
	forEachDict(context, (dict) => {
		for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
			const value = dict.get(name(key));
			if (value instanceof PDFRef) tags.add(value.tag);
		}
	});
	return tags;
}

function thumbnails(doc: PDFDocument): Set<string> {
	const tags = new Set<string>();
	for (const page of doc.getPages()) {
		const thumb = page.node.get(name('Thumb'));
		if (thumb instanceof PDFRef) tags.add(thumb.tag);
	}
	return tags;
}

export function isSigned(context: PDFContext): boolean {
	let signed = false;
	forEachDict(context, (dict) => {
		if (dict.has(name('ByteRange')) && dict.has(name('Contents'))) signed = true;
	});
	return signed;
}

export function breakdown(doc: PDFDocument, fileSize: number): Breakdown {
	const context = doc.context;
	const fonts = fontFiles(context);
	const thumbs = thumbnails(doc);
	const masks = maskRefs(context);
	const out: Breakdown = {
		total: fileSize,
		images: { count: 0, bytes: 0 },
		fonts: { count: 0, bytes: 0 },
		content: 0,
		extras: 0,
		other: 0,
		compressible: 0,
		signed: isSigned(context),
	};
	const reachable = new Set<string>();
	for (const page of doc.getPages()) {
		const contents = page.node.Contents();
		const parts = contents instanceof PDFArray ? contents.asArray() : [page.node.get(name('Contents'))];
		for (const part of parts) if (part instanceof PDFRef) reachable.add(part.tag);
	}
	for (const [ref, obj] of context.enumerateIndirectObjects()) {
		if (!(obj instanceof PDFRawStream)) continue;
		const size = obj.contents.length;
		const subtype = obj.dict.lookup(name('Subtype'));
		if (subtype === name('Image')) {
			out.images.count++;
			out.images.bytes += size;
			if (imageInfo(ref, obj, masks)) out.compressible++;
		} else if (fonts.has(ref.tag)) {
			out.fonts.count++;
			out.fonts.bytes += size;
		} else if (subtype === name('Form') || reachable.has(ref.tag)) {
			out.content += size;
		} else if (obj.dict.lookup(name('Type')) === name('Metadata') || thumbs.has(ref.tag)) {
			out.extras += size;
		}
	}
	out.other = Math.max(0, fileSize - out.images.bytes - out.fonts.bytes - out.content - out.extras);
	return out;
}

// ----- Images -----

interface ImageInfo {
	ref: PDFRef;
	stream: PDFRawStream;
	width: number;
	height: number;
	components: 1 | 3;
	kind: 'jpeg' | 'raw';
	predictor?: { predictor: number; colors: number; columns: number };
}

/** Images used as another image's mask: they must stay exact. */
function maskRefs(context: PDFContext): Set<string> {
	const tags = new Set<string>();
	for (const [, obj] of context.enumerateIndirectObjects()) {
		if (!(obj instanceof PDFStream)) continue;
		for (const key of ['SMask', 'Mask']) {
			const value = obj.dict.get(name(key));
			if (value instanceof PDFRef) tags.add(value.tag);
		}
	}
	return tags;
}

/** Number of colour components of an image colour space this tool can re-encode, if any. */
export function components(context: PDFContext, space: PDFObject | undefined): 1 | 3 | undefined {
	const value = space instanceof PDFRef ? context.lookup(space) : space;
	if (value === name('DeviceGray')) return 1;
	if (value === name('DeviceRGB')) return 3;
	if (!(value instanceof PDFArray) || value.size() < 2) return undefined;
	const family = value.lookup(0);
	if (family === name('CalGray')) return 1;
	if (family === name('CalRGB')) return 3;
	if (family === name('ICCBased')) {
		const profile = value.lookup(1);
		const n = profile instanceof PDFStream ? profile.dict.lookup(name('N')) : undefined;
		const count = n instanceof PDFNumber ? n.asNumber() : 0;
		return count === 1 || count === 3 ? count : undefined;
	}
	return undefined;
}

const integer = (value: PDFObject | undefined, fallback?: number) =>
	value instanceof PDFNumber && Number.isInteger(value.asNumber()) ? value.asNumber() : fallback;

/** The single filter of a stream (undefined: none; null: several or unreadable). */
function singleFilter(dict: PDFDict): { filter?: PDFName; parms?: PDFDict } | null {
	const filter = dict.lookup(name('Filter'));
	const parms = dict.lookup(name('DecodeParms'));
	if (filter === undefined) return {};
	if (filter instanceof PDFName) return { filter, parms: parms instanceof PDFDict ? parms : undefined };
	if (filter instanceof PDFArray && filter.size() === 1) {
		const only = filter.lookup(0);
		const first = parms instanceof PDFArray ? parms.lookup(0) : parms;
		if (only instanceof PDFName) return { filter: only, parms: first instanceof PDFDict ? first : undefined };
	}
	return null;
}

/** What re-encoding needs to know about an image, or undefined if it's best left alone. */
function imageInfo(ref: PDFRef, stream: PDFRawStream, masks: Set<string>): ImageInfo | undefined {
	const dict = stream.dict;
	const context = dict.context;
	if (dict.lookup(name('Subtype')) !== name('Image') || masks.has(ref.tag)) return undefined;
	if (dict.lookup(name('ImageMask')) === PDFBool.True) return undefined;
	if (integer(dict.lookup(name('BitsPerComponent'))) !== 8) return undefined;
	// Decode arrays, colour-key masks and pre-multiplied soft masks depend on exact pixel values.
	if (dict.has(name('Decode')) || dict.lookup(name('Mask')) instanceof PDFArray) return undefined;
	const smask = dict.lookup(name('SMask'));
	if (smask instanceof PDFStream && smask.dict.has(name('Matte'))) return undefined;
	const width = integer(dict.lookup(name('Width')));
	const height = integer(dict.lookup(name('Height')));
	if (!width || !height || width < 1 || height < 1) return undefined;
	const count = components(context, dict.get(name('ColorSpace')));
	if (!count) return undefined;
	const filter = singleFilter(dict);
	if (!filter) return undefined;
	const base = { ref, stream, width, height, components: count };
	if (filter.filter === name('DCTDecode')) {
		// ColorTransform overrides how the JPEG's colours are stored; leave those to the original.
		return filter.parms?.has(name('ColorTransform')) ? undefined : { ...base, kind: 'jpeg' };
	}
	if (filter.filter !== undefined && filter.filter !== name('FlateDecode')) return undefined;
	const predictor = integer(filter.parms?.lookup(name('Predictor')), 1)!;
	if (predictor === 1) return { ...base, kind: 'raw' };
	const colors = integer(filter.parms?.lookup(name('Colors')), 1);
	const bits = integer(filter.parms?.lookup(name('BitsPerComponent')), 8);
	const columns = integer(filter.parms?.lookup(name('Columns')), 1);
	if ((predictor !== 2 && predictor < 10) || colors !== count || bits !== 8 || columns !== width)
		return undefined;
	return { ...base, kind: 'raw', predictor: { predictor, colors, columns } };
}

/** Undo a PNG (10–15) or TIFF (2) predictor on 8-bit samples. */
export function unpredict(
	data: Uint8Array,
	predictor: number,
	colors: number,
	columns: number,
): Uint8Array | undefined {
	const row = colors * columns;
	if (predictor === 2) {
		const out = data.slice();
		for (let start = 0; start + row <= out.length; start += row)
			for (let i = colors; i < row; i++) out[start + i] = (out[start + i]! + out[start + i - colors]!) & 255;
		return out;
	}
	const rows = Math.floor(data.length / (row + 1));
	const out = new Uint8Array(rows * row);
	let previous = new Uint8Array(row);
	for (let r = 0; r < rows; r++) {
		const type = data[r * (row + 1)];
		const source = data.subarray(r * (row + 1) + 1, (r + 1) * (row + 1));
		const current = out.subarray(r * row, (r + 1) * row);
		for (let i = 0; i < row; i++) {
			const left = i >= colors ? current[i - colors]! : 0;
			const up = previous[i]!;
			const upLeft = i >= colors ? previous[i - colors]! : 0;
			let guess: number;
			if (type === 0) guess = 0;
			else if (type === 1) guess = left;
			else if (type === 2) guess = up;
			else if (type === 3) guess = (left + up) >> 1;
			else if (type === 4) {
				const p = left + up - upLeft;
				const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
				guess = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
			} else return undefined;
			current[i] = (source[i]! + guess) & 255;
		}
		previous = current;
	}
	return out;
}

/** An uncompressed image's samples (width × height × components bytes), if they can be read. */
function rawSamples(info: ImageInfo): Uint8Array | undefined {
	let data: Uint8Array;
	try {
		data = decodePDFRawStream(info.stream).decode();
	} catch {
		return undefined;
	}
	if (info.predictor) {
		const { predictor, colors, columns } = info.predictor;
		const out = unpredict(data, predictor, colors, columns);
		if (!out) return undefined;
		data = out;
	}
	const size = info.width * info.height * info.components;
	return data.length >= size ? data.subarray(0, size) : undefined;
}

/**
 * Whether an image looks like a photo or scan (many colours: JPEG suits it)
 * rather than a chart, logo or screenshot (few colours: JPEG would smear it).
 */
export function looksLikePhoto(samples: Uint8Array, channels: 1 | 3): boolean {
	const pixels = Math.floor(samples.length / channels);
	const step = Math.max(1, Math.floor(pixels / 40_000));
	const seen = new Set<number>();
	const enough = channels === 1 ? 48 : 1024;
	for (let p = 0; p < pixels; p += step) {
		const i = p * channels;
		seen.add(channels === 1 ? samples[i]! : (samples[i]! << 16) | (samples[i + 1]! << 8) | samples[i + 2]!);
		if (seen.size >= enough) return true;
	}
	return false;
}

function toRgba(samples: Uint8Array, channels: 1 | 3, pixels: number): Uint8ClampedArray {
	const out = new Uint8ClampedArray(pixels * 4);
	for (let p = 0; p < pixels; p++) {
		const i = p * channels;
		out[p * 4] = samples[i]!;
		out[p * 4 + 1] = samples[channels === 1 ? i : i + 1]!;
		out[p * 4 + 2] = samples[channels === 1 ? i : i + 2]!;
		out[p * 4 + 3] = 255;
	}
	return out;
}

function fromRgba(rgba: Uint8ClampedArray, channels: 1 | 3): Uint8Array {
	const pixels = rgba.length / 4;
	const out = new Uint8Array(pixels * channels);
	for (let p = 0; p < pixels; p++)
		for (let c = 0; c < channels; c++) out[p * channels + c] = rgba[p * 4 + c]!;
	return out;
}

/**
 * The size to resize an image to so that it keeps `dpi` pixels per inch at the
 * largest size it's drawn. Unchanged if it isn't sharper than that by a margin,
 * or if where it's drawn is unknown.
 */
export function targetSize(
	width: number,
	height: number,
	drawn: DrawnSize | undefined,
	dpi: number,
): { width: number; height: number } {
	if (!drawn || dpi <= 0 || !(drawn.width > 0) || !(drawn.height > 0)) return { width, height };
	const scale = Math.max(((drawn.width / 72) * dpi) / width, ((drawn.height / 72) * dpi) / height);
	if (scale * RESIZE_THRESHOLD >= 1) return { width, height };
	return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A copy of an image's dictionary describing new samples. */
function imageDict(
	info: ImageInfo,
	width: number,
	height: number,
	filter: 'DCTDecode' | 'FlateDecode',
): PDFDict {
	const context = info.stream.dict.context;
	const dict = info.stream.dict.clone(context);
	for (const key of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(name(key));
	dict.set(name('Width'), PDFNumber.of(width));
	dict.set(name('Height'), PDFNumber.of(height));
	dict.set(name('BitsPerComponent'), PDFNumber.of(8));
	dict.set(name('Filter'), name(filter));
	// The browser's JPEG encoder writes colour, so grey images become RGB ones.
	if (filter === 'DCTDecode' && info.components === 1) dict.set(name('ColorSpace'), name('DeviceRGB'));
	return dict;
}

/** A smaller version of one image, or undefined to keep it as it is. */
async function shrinkImage<B extends Bitmap>(
	info: ImageInfo,
	drawn: DrawnSize | undefined,
	options: CompressOptions,
	codec: ImageCodec<B>,
): Promise<PDFRawStream | undefined> {
	const original = info.stream.contents.length;
	const target = targetSize(info.width, info.height, drawn, options.dpi);
	const resized = target.width < info.width || target.height < info.height;
	let image: B | null;
	let photo = true;
	if (info.kind === 'jpeg') {
		image = await codec.decodeJpeg(info.stream.contents, target.width, target.height);
	} else {
		const samples = rawSamples(info);
		if (!samples) return undefined;
		photo = looksLikePhoto(samples, info.components);
		// Exact pixels at full size are left to the lossless pass.
		if (!photo && !resized) return undefined;
		const rgba = toRgba(samples, info.components, info.width * info.height);
		image = await codec.fromPixels(rgba, info.width, info.height, target.width, target.height);
	}
	if (!image) return undefined;
	try {
		let contents: Uint8Array;
		let filter: 'DCTDecode' | 'FlateDecode';
		if (photo) {
			contents = await codec.encodeJpeg(image, options.quality);
			filter = 'DCTDecode';
		} else {
			const samples = fromRgba(await codec.pixels(image), info.components);
			contents = info.stream.dict.context.flateStream(samples).contents;
			filter = 'FlateDecode';
		}
		if (contents.length >= original * MIN_SAVING) return undefined;
		return PDFRawStream.of(imageDict(info, image.width, image.height, filter), contents);
	} finally {
		codec.release(image);
	}
}

// ----- Lossless clean-up -----

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/** Point every reference in `map` (tag → ref) at its replacement, everywhere in the file. */
function redirect(context: PDFContext, map: Map<string, PDFRef>): void {
	const visit = (obj: PDFObject): void => {
		if (obj instanceof PDFDict) {
			for (const [key, value] of obj.entries()) {
				const target = value instanceof PDFRef ? map.get(value.tag) : undefined;
				if (target) obj.set(key, target);
				else visit(value);
			}
		} else if (obj instanceof PDFArray) {
			for (let i = 0; i < obj.size(); i++) {
				const value = obj.get(i);
				const target = value instanceof PDFRef ? map.get(value.tag) : undefined;
				if (target) obj.set(i, target);
				else visit(value);
			}
		} else if (obj instanceof PDFStream) {
			visit(obj.dict);
		}
	};
	for (const [, obj] of context.enumerateIndirectObjects()) visit(obj);
}

/**
 * Keep one copy of streams that are byte-for-byte the same (fonts and images
 * repeated by merging or by careless software). Returns how many were merged.
 */
export function mergeDuplicates(context: PDFContext): number {
	let merged = 0;
	// Merging can make more streams equal (two images whose masks were duplicates).
	for (let pass = 0; pass < 4; pass++) {
		const groups = new Map<string, [PDFRef, PDFRawStream][]>();
		const map = new Map<string, PDFRef>();
		for (const [ref, obj] of context.enumerateIndirectObjects()) {
			if (!(obj instanceof PDFRawStream)) continue;
			const key = `${obj.contents.length} ${obj.dict.toString()}`;
			const group = groups.get(key);
			const same = group?.find(([, other]) => equalBytes(other.contents, obj.contents));
			if (same) map.set(ref.tag, same[0]);
			else if (group) group.push([ref, obj]);
			else groups.set(key, [[ref, obj]]);
		}
		if (!map.size) break;
		redirect(context, map);
		for (const [ref] of context.enumerateIndirectObjects()) if (map.has(ref.tag)) context.delete(ref);
		merged += map.size;
	}
	return merged;
}

const LOSSLESS_FILTERS = new Set([
	'FlateDecode',
	'LZWDecode',
	'ASCII85Decode',
	'ASCIIHexDecode',
	'RunLengthDecode',
]);
/** Streams that decode to more than this are left alone, to keep memory in check. */
const MAX_DECODED = 128 * 1024 * 1024;

/** The stream's filters, if every one of them is lossless and can be undone here. */
function losslessFilters(dict: PDFDict): boolean {
	const filter = dict.lookup(name('Filter'));
	const filters = filter === undefined ? [] : filter instanceof PDFArray ? filter.asArray() : [filter];
	if (!filters.every((f) => f instanceof PDFName && LOSSLESS_FILTERS.has(f.decodeText()))) return false;
	// Predictors (used by images) aren't undone by the decoder.
	const parms = dict.lookup(name('DecodeParms'));
	const list = parms instanceof PDFArray ? parms.asArray() : [parms];
	return list.every((p) => {
		const value = p instanceof PDFRef ? dict.context.lookup(p) : p;
		return !(value instanceof PDFDict) || (integer(value.lookup(name('Predictor')), 1) ?? 1) <= 1;
	});
}

/**
 * Compress streams that are stored uncompressed or with weak filters (ASCII
 * encodings, LZW, low-effort Deflate) with Deflate. Returns how many changed.
 */
export async function deflateStreams(context: PDFContext, skip: Set<string>): Promise<number> {
	let changed = 0;
	let work = 0;
	for (const [ref, obj] of context.enumerateIndirectObjects()) {
		if (!(obj instanceof PDFRawStream) || skip.has(ref.tag)) continue;
		// XMP should stay readable as plain text (PDF/A requires it).
		if (obj.dict.lookup(name('Type')) === name('Metadata')) continue;
		if (obj.contents.length < 64 || !losslessFilters(obj.dict)) continue;
		let decoded: Uint8Array;
		try {
			decoded = decodePDFRawStream(obj).decode();
		} catch {
			continue;
		}
		if (decoded.length > MAX_DECODED) continue;
		const deflated = context.flateStream(decoded).contents;
		if (deflated.length < obj.contents.length) {
			const dict = obj.dict.clone(context);
			for (const key of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(name(key));
			dict.set(name('Filter'), name('FlateDecode'));
			context.assign(ref, PDFRawStream.of(dict, deflated));
			changed++;
		}
		// Let the page breathe between large streams.
		work += decoded.length;
		if (work > 8 * 1024 * 1024) {
			work = 0;
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	}
	return changed;
}

/** Remove XMP metadata, private application data and page thumbnails. */
export function removeExtras(doc: PDFDocument): void {
	removeXmpAndPieceInfo(doc.context);
	for (const page of doc.getPages()) page.node.delete(name('Thumb'));
}

// ----- Putting it together -----

export interface CompressResult {
	bytes: Uint8Array;
	/** Images replaced by smaller versions. */
	images: number;
	/** Images that couldn't be decoded or encoded, kept as they were. */
	failed: number;
	/** Duplicate streams merged. */
	duplicates: number;
	/** Other streams recompressed. */
	streams: number;
}

export interface Progress {
	done: number;
	total: number;
}

export async function compressPdf<B extends Bitmap>(
	input: Uint8Array,
	options: CompressOptions,
	codec?: ImageCodec<B>,
	onProgress?: (progress: Progress) => void,
): Promise<CompressResult> {
	const problem = checkOptions(options);
	if (problem) throw new Error(problem);
	const doc = await loadPdf(input);
	const context = doc.context;
	if (options.removeExtras) removeExtras(doc);
	// Unused objects first, so no time is spent on images nothing shows.
	pruneUnreachable(context);
	const duplicates = mergeDuplicates(context);

	const replaced = new Set<string>();
	let failed = 0;
	if (options.images && codec) {
		const drawn = drawnSizes(doc);
		const masks = maskRefs(context);
		const images: ImageInfo[] = [];
		for (const [ref, obj] of context.enumerateIndirectObjects()) {
			const info = obj instanceof PDFRawStream ? imageInfo(ref, obj, masks) : undefined;
			if (info) images.push(info);
		}
		for (const [index, info] of images.entries()) {
			onProgress?.({ done: index, total: images.length });
			try {
				const smaller = await shrinkImage(info, drawn.get(info.ref.tag), options, codec);
				if (smaller) {
					context.assign(info.ref, smaller);
					replaced.add(info.ref.tag);
				}
			} catch {
				failed++;
			}
		}
		onProgress?.({ done: images.length, total: images.length });
	}

	const streams = await deflateStreams(context, replaced);
	pruneUnreachable(context);
	const bytes = await doc.save({
		useObjectStreams: true,
		addDefaultPage: false,
		updateFieldAppearances: false,
	});
	return { bytes, images: replaced.size, failed, duplicates, streams };
}

/** A sentence about what was done, for the page. */
export function describeResult(result: CompressResult): string {
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const parts: string[] = [];
	if (result.images) parts.push(`${plural(result.images, 'image')} made smaller`);
	if (result.duplicates) parts.push(`${plural(result.duplicates, 'duplicate')} merged`);
	if (result.streams) parts.push(`${plural(result.streams, 'other part')} recompressed`);
	let text = parts.length ? `${parts.join(', ')}.` : 'Only the file structure was optimised.';
	if (result.failed)
		text += ` ${plural(result.failed, 'image')} couldn't be read by this browser and ${result.failed === 1 ? 'was' : 'were'} kept as ${result.failed === 1 ? 'it was' : 'they were'}.`;
	return text.charAt(0).toUpperCase() + text.slice(1);
}
