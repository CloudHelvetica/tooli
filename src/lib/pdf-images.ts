/**
 * Reading image XObjects with pdf-lib: colour components, filter chains and
 * PNG/TIFF predictors. Shared by the PDF compressor and the image extractor.
 * Pure — works in the browser and in Node tests.
 */
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRawStream,
	PDFRef,
	PDFStream,
	type PDFContext,
	type PDFObject,
} from 'pdf-lib';

const name = (value: string) => PDFName.of(value);

/** An integer value, or `fallback` for anything else. */
export const integer = (value: PDFObject | undefined, fallback?: number) =>
	value instanceof PDFNumber && Number.isInteger(value.asNumber()) ? value.asNumber() : fallback;

/** Number of colour components of an image colour space that can be re-encoded as grey or RGB, if any. */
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

/** The single filter of a stream (undefined: none; null: several or unreadable). */
export function singleFilter(dict: PDFDict): { filter?: PDFName; parms?: PDFDict } | null {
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

export interface FilterStep {
	/** Filter name without the slash, e.g. "FlateDecode". */
	filter: string;
	parms?: PDFDict;
}

const ABBREVIATIONS: Record<string, string> = {
	AHx: 'ASCIIHexDecode',
	A85: 'ASCII85Decode',
	LZW: 'LZWDecode',
	Fl: 'FlateDecode',
	RL: 'RunLengthDecode',
	CCF: 'CCITTFaxDecode',
	DCT: 'DCTDecode',
};

/** A stream's filters in the order they are undone, or undefined if the list can't be read. */
export function filterChain(dict: PDFDict): FilterStep[] | undefined {
	const filter = dict.lookup(name('Filter'));
	const parms = dict.lookup(name('DecodeParms'));
	const filters = filter === undefined ? [] : filter instanceof PDFArray ? filter.asArray() : [filter];
	const list = parms instanceof PDFArray ? parms.asArray() : [parms];
	const out: FilterStep[] = [];
	for (const [index, item] of filters.entries()) {
		const value = item instanceof PDFRef ? dict.context.lookup(item) : item;
		if (!(value instanceof PDFName)) return undefined;
		const raw = value.decodeText();
		const p = list[index];
		const resolved = p instanceof PDFRef ? dict.context.lookup(p) : p;
		out.push({
			filter: ABBREVIATIONS[raw] ?? raw,
			parms: resolved instanceof PDFDict ? resolved : undefined,
		});
	}
	return out;
}

/** Filters pdf-lib can undo. */
export const GENERAL_FILTERS = new Set([
	'FlateDecode',
	'LZWDecode',
	'ASCII85Decode',
	'ASCIIHexDecode',
	'RunLengthDecode',
]);

/**
 * Undo the general-purpose filters (Deflate, LZW, ASCII encodings, run length) at
 * the start of a stream's chain, stopping at an image codec (JPEG, JPEG 2000,
 * JBIG2, CCITT fax). Predictors are not undone: see `unpredict`. Throws when
 * the data is damaged or a filter is unknown.
 */
export function undoGeneralFilters(
	stream: PDFRawStream,
	steps: FilterStep[],
): { data: Uint8Array; rest: FilterStep[] } {
	let count = 0;
	while (count < steps.length && GENERAL_FILTERS.has(steps[count]!.filter)) count++;
	if (count === 0) return { data: stream.contents, rest: steps };
	const context = stream.dict.context;
	const dict = context.obj({}) as PDFDict;
	const head = steps.slice(0, count);
	dict.set(name('Filter'), context.obj(head.map((s) => name(s.filter))));
	dict.set(name('DecodeParms'), context.obj(head.map((s) => s.parms ?? null)));
	const data = decodePDFRawStream(PDFRawStream.of(dict, stream.contents)).decode();
	return { data, rest: steps.slice(count) };
}

/**
 * Undo a PNG (10–15) or TIFF (2) predictor. `colors` × `bits` per pixel,
 * `columns` pixels per row. TIFF predictors are undone for 8- and 16-bit
 * samples only. Undefined when the data can't be read.
 */
export function unpredict(
	data: Uint8Array,
	predictor: number,
	colors: number,
	columns: number,
	bits = 8,
): Uint8Array | undefined {
	const row = Math.ceil((colors * bits * columns) / 8);
	if (predictor === 2) {
		const out = data.slice();
		if (bits === 8) {
			for (let start = 0; start + row <= out.length; start += row)
				for (let i = colors; i < row; i++)
					out[start + i] = (out[start + i]! + out[start + i - colors]!) & 255;
			return out;
		}
		if (bits === 16) {
			const stride = colors * 2;
			for (let start = 0; start + row <= out.length; start += row)
				for (let i = stride; i + 1 < row; i += 2) {
					const sum =
						((out[start + i]! << 8) | out[start + i + 1]!) +
						((out[start + i - stride]! << 8) | out[start + i - stride + 1]!);
					out[start + i] = (sum >> 8) & 255;
					out[start + i + 1] = sum & 255;
				}
			return out;
		}
		return undefined;
	}
	// PNG predictors work on bytes: "left" is the same byte of the previous pixel.
	const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
	const rows = Math.floor(data.length / (row + 1));
	const out = new Uint8Array(rows * row);
	let previous = new Uint8Array(row);
	for (let r = 0; r < rows; r++) {
		const type = data[r * (row + 1)];
		const source = data.subarray(r * (row + 1) + 1, (r + 1) * (row + 1));
		const current = out.subarray(r * row, (r + 1) * row);
		for (let i = 0; i < row; i++) {
			const left = i >= bpp ? current[i - bpp]! : 0;
			const up = previous[i]!;
			const upLeft = i >= bpp ? previous[i - bpp]! : 0;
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
