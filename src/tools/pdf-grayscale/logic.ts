/**
 * Turn a PDF grey without turning it into pictures: every colour the pages set (text, lines,
 * fills) is replaced by the grey of the same lightness, and colour images are converted to
 * greyscale. Colour spaces stay as they are, so RGB colours become equal-channel RGB and CMYK
 * colours become black ink only. Pure — works in the browser and in Node tests; JPEG images
 * go through an `ImageCodec` the page provides.
 */
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { loadPdf } from '~/lib/pdf';
import { filterChain, integer, undoGeneralFilters, unpredict } from '~/lib/pdf-images';

const name = (value: string) => PDFName.of(value);

// ----- Colour maths -----

/** Lightness of an sRGB colour (components 0–1), Rec. 601 weights as most tools use. */
export const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Naive CMYK → grey, as most viewers convert without a colour profile. */
export function cmykGray(c: number, m: number, y: number, k: number): number {
	return luma((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));
}

const fmt = (n: number) => {
	const r = Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
	return String(r);
};

// ----- Colour spaces -----

/** What a colour space is, as far as greying it goes. */
type SpaceKind = 'gray' | 'rgb' | 'cmyk' | 'other';

function deref(context: PDFContext, obj: PDFObject | undefined): PDFObject | undefined {
	return obj instanceof PDFRef ? context.lookup(obj) : obj;
}

export function spaceKind(context: PDFContext, space: PDFObject | undefined): SpaceKind {
	const value = deref(context, space);
	if (value === name('DeviceGray') || value === name('G')) return 'gray';
	if (value === name('DeviceRGB') || value === name('RGB')) return 'rgb';
	if (value === name('DeviceCMYK') || value === name('CMYK')) return 'cmyk';
	if (value instanceof PDFArray && value.size() >= 1) {
		const family = deref(context, value.get(0));
		if (family === name('CalGray')) return 'gray';
		if (family === name('CalRGB')) return 'rgb';
		if (family === name('ICCBased')) {
			const profile = deref(context, value.get(1));
			const n = profile instanceof PDFStream ? integer(profile.dict.lookup(name('N'))) : undefined;
			return n === 1 ? 'gray' : n === 3 ? 'rgb' : n === 4 ? 'cmyk' : 'other';
		}
	}
	return 'other';
}

const COMPONENTS: Record<SpaceKind, number> = { gray: 1, rgb: 3, cmyk: 4, other: 0 };

/** Grey a colour, given as numbers in a space of this kind; undefined when it can't be. */
function grayColor(kind: SpaceKind, values: number[]): string | undefined {
	if (values.length !== COMPONENTS[kind] || kind === 'other') return undefined;
	if (kind === 'gray') return values.map(fmt).join(' ');
	if (kind === 'rgb') {
		const v = fmt(luma(values[0]!, values[1]!, values[2]!));
		return `${v} ${v} ${v}`;
	}
	return `0 0 0 ${fmt(1 - cmykGray(values[0]!, values[1]!, values[2]!, values[3]!))}`;
}

/**
 * Rewrite an Indexed colour space's palette in place, so every entry is grey.
 * Returns whether it did.
 */
function grayIndexed(context: PDFContext, space: PDFObject | undefined, done: Set<PDFObject>): boolean {
	const value = deref(context, space);
	if (!(value instanceof PDFArray) || value.size() !== 4) return false;
	if (deref(context, value.get(0)) !== name('Indexed') && deref(context, value.get(0)) !== name('I'))
		return false;
	if (done.has(value)) return true;
	const kind = spaceKind(context, value.get(1));
	const n = COMPONENTS[kind];
	if (!n || kind === 'gray') return kind === 'gray';
	const lookupRef = value.get(3);
	const lookup = deref(context, lookupRef);
	let bytes: Uint8Array | undefined;
	if (lookup instanceof PDFString || lookup instanceof PDFHexString) bytes = lookup.asBytes();
	else if (lookup instanceof PDFRawStream) {
		try {
			bytes = decodePDFRawStream(lookup).decode();
		} catch {
			return false;
		}
	}
	if (!bytes) return false;
	const out = bytes.slice();
	for (let i = 0; i + n <= out.length; i += n) {
		if (kind === 'rgb') {
			const v = Math.round(luma(out[i]!, out[i + 1]!, out[i + 2]!));
			out[i] = out[i + 1] = out[i + 2] = v;
		} else {
			const g = cmykGray(out[i]! / 255, out[i + 1]! / 255, out[i + 2]! / 255, out[i + 3]! / 255);
			out[i] = out[i + 1] = out[i + 2] = 0;
			out[i + 3] = Math.round((1 - g) * 255);
		}
	}
	const replacement = PDFHexString.of([...out].map((b) => b.toString(16).padStart(2, '0')).join(''));
	if (lookupRef instanceof PDFRef) context.assign(lookupRef, replacement);
	else value.set(3, replacement);
	done.add(value);
	return true;
}

// ----- Content streams -----

const isSpace = (b: number | undefined) => b === 32 || b === 10 || b === 13 || b === 9 || b === 12 || b === 0;
const isDelimiter = (b: number | undefined) =>
	b === 40 ||
	b === 41 ||
	b === 60 ||
	b === 62 ||
	b === 91 ||
	b === 93 ||
	b === 123 ||
	b === 125 ||
	b === 47 ||
	b === 37;

interface Operand {
	start: number;
	end: number;
	/** A number, a name ("/Name"), or null for anything else. */
	value: number | string | null;
}

/**
 * Call `onOperator` for each operator in a content stream with its operands and where it ends.
 * Strings, arrays, dictionaries, comments and inline image data are skipped correctly.
 */
export function tokenize(
	bytes: Uint8Array,
	onOperator: (op: string, operands: Operand[], end: number) => void,
): void {
	const n = bytes.length;
	let i = 0;
	let operands: Operand[] = [];
	let depth = 0; // inside [ ] or << >>
	let arrayStart = 0;
	const text = (s: number, e: number) => String.fromCharCode(...bytes.subarray(s, e));
	const push = (start: number, value: number | string | null) => {
		if (depth === 0) operands.push({ start, end: i, value });
	};
	while (i < n) {
		const b = bytes[i]!;
		const start = i;
		if (isSpace(b)) i++;
		else if (b === 37) while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
		else if (b === 40) {
			let d = 0;
			for (; i < n; i++) {
				const c = bytes[i];
				if (c === 92) i++;
				else if (c === 40) d++;
				else if (c === 41 && --d === 0) break;
			}
			i++;
			push(start, null);
		} else if (b === 60 && bytes[i + 1] !== 60) {
			while (i < n && bytes[i] !== 62) i++;
			i++;
			push(start, null);
		} else if (b === 47) {
			i++;
			while (i < n && !isSpace(bytes[i]) && !isDelimiter(bytes[i])) i++;
			push(start, text(start, i));
		} else if (b === 91 || (b === 60 && bytes[i + 1] === 60)) {
			if (depth === 0) arrayStart = i;
			depth++;
			i += b === 91 ? 1 : 2;
		} else if (b === 93 || (b === 62 && bytes[i + 1] === 62)) {
			depth = Math.max(0, depth - 1);
			i += b === 93 ? 1 : 2;
			if (depth === 0) operands.push({ start: arrayStart, end: i, value: null });
		} else if (isDelimiter(b)) i++;
		else {
			while (i < n && !isSpace(bytes[i]) && !isDelimiter(bytes[i])) i++;
			if (depth > 0) continue;
			const word = text(start, i);
			if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) push(start, Number(word));
			else if (word === 'true' || word === 'false' || word === 'null') push(start, null);
			else if (word === 'ID') {
				i++;
				while (
					i < n &&
					!(
						isSpace(bytes[i - 1]) &&
						bytes[i] === 69 &&
						bytes[i + 1] === 73 &&
						(i + 2 >= n || isSpace(bytes[i + 2]))
					)
				)
					i++;
				i += 2;
				operands = [];
			} else {
				onOperator(word, operands, i);
				operands = [];
			}
		}
	}
}

/** What greying a document found and did. */
export interface GrayReport {
	colours: number;
	images: number;
	/** Things left in colour: shadings, spot colours, images in formats this can't decode. */
	kept: Set<string>;
}

/**
 * Grey every colour a content stream sets. `spaceOf` resolves a named colour space in the
 * stream's resources. Returns the new bytes, or undefined if nothing changed.
 */
export function grayContent(
	bytes: Uint8Array,
	spaceOf: (name: string) => SpaceKind,
	report: GrayReport,
): Uint8Array | undefined {
	const edits: { start: number; end: number; text: string }[] = [];
	// The current fill and stroke colour space, saved and restored with q/Q.
	let fill: SpaceKind = 'gray';
	let stroke: SpaceKind = 'gray';
	const stack: [SpaceKind, SpaceKind][] = [];
	const numbers = (ops: Operand[]) =>
		ops.map((o) => o.value).filter((v): v is number => typeof v === 'number');
	tokenize(bytes, (op, operands, end) => {
		switch (op) {
			case 'q':
				stack.push([fill, stroke]);
				return;
			case 'Q':
				[fill, stroke] = stack.pop() ?? ['gray', 'gray'];
				return;
			case 'g':
				fill = 'gray';
				return;
			case 'G':
				stroke = 'gray';
				return;
			case 'cs':
			case 'CS': {
				const n = operands.at(-1)?.value;
				const kind =
					n === '/DeviceGray'
						? 'gray'
						: n === '/DeviceRGB'
							? 'rgb'
							: n === '/DeviceCMYK'
								? 'cmyk'
								: n === '/Pattern'
									? 'other'
									: typeof n === 'string'
										? spaceOf(n.slice(1))
										: 'other';
				if (op === 'cs') fill = kind;
				else stroke = kind;
				if (kind === 'other' && n !== '/Pattern') report.kept.add('spot colours');
				return;
			}
		}
		let kind: SpaceKind | undefined;
		if (op === 'rg' || op === 'RG') kind = 'rgb';
		else if (op === 'k' || op === 'K') kind = 'cmyk';
		else if (op === 'sc' || op === 'scn') kind = fill;
		else if (op === 'SC' || op === 'SCN') kind = stroke;
		else {
			if (op === 'sh') report.kept.add('gradients');
			return;
		}
		if (op === 'rg' || op === 'k') fill = kind;
		if (op === 'RG' || op === 'K') stroke = kind;
		// scn with a pattern name: leave it.
		if (operands.some((o) => typeof o.value !== 'number')) return;
		const values = numbers(operands);
		const gray = grayColor(kind, values);
		if (gray === undefined || operands.length === 0) return;
		if (kind === 'gray') return;
		edits.push({ start: operands[0]!.start, end: end - op.length, text: `${gray} ` });
		report.colours++;
	});
	if (!edits.length) return undefined;
	const parts: Uint8Array[] = [];
	let at = 0;
	const encoder = new TextEncoder();
	for (const e of edits) {
		parts.push(bytes.subarray(at, e.start), encoder.encode(e.text));
		at = e.end;
	}
	parts.push(bytes.subarray(at));
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

// ----- Images -----

export interface GrayCodec {
	/** Decode a JPEG to RGBA pixels, or null if it can't be read. */
	decodeJpeg(bytes: Uint8Array): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null>;
	/** Encode grey pixels (one byte each) as a JPEG. */
	encodeGrayJpeg(gray: Uint8Array, width: number, height: number, quality: number): Promise<Uint8Array>;
}

async function grayImage(
	context: PDFContext,
	ref: PDFRef,
	stream: PDFRawStream,
	codec: GrayCodec | null,
	report: GrayReport,
	indexedDone: Set<PDFObject>,
): Promise<void> {
	const dict = stream.dict;
	if (dict.lookup(name('ImageMask'))?.toString() === 'true') return;
	const space = dict.get(name('ColorSpace'));
	if (grayIndexed(context, space, indexedDone)) {
		report.images++;
		return;
	}
	const kind = spaceKind(context, space);
	if (kind === 'gray') return;
	if (kind === 'other') {
		if (space !== undefined) report.kept.add('some images');
		return;
	}
	const width = integer(dict.lookup(name('Width')));
	const height = integer(dict.lookup(name('Height')));
	const bits = integer(dict.lookup(name('BitsPerComponent')), 8);
	const steps = filterChain(dict);
	if (!width || !height || !steps) return (report.kept.add('some images'), undefined);
	const colors = COMPONENTS[kind];
	let decoded: { data: Uint8Array; rest: typeof steps };
	try {
		decoded = undoGeneralFilters(stream, steps);
	} catch {
		report.kept.add('some images');
		return;
	}
	let gray: Uint8Array | undefined;
	if (decoded.rest.length === 0 && bits === 8) {
		const parms = steps.at(-1)?.parms;
		const predictor = integer(parms?.lookup(name('Predictor')), 1) ?? 1;
		let data: Uint8Array | undefined = decoded.data;
		if (predictor > 1) data = unpredict(data, predictor, colors, width);
		if (!data || data.length < width * height * colors) {
			report.kept.add('some images');
			return;
		}
		gray = new Uint8Array(width * height);
		for (let p = 0, i = 0; p < gray.length; p++, i += colors) {
			gray[p] =
				kind === 'rgb'
					? Math.round(luma(data[i]!, data[i + 1]!, data[i + 2]!))
					: Math.round(
							255 * cmykGray(data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255, data[i + 3]! / 255),
						);
		}
		// A Decode array changes what the samples mean; without one the defaults apply.
		if (dict.lookup(name('Decode'))) {
			report.kept.add('some images');
			return;
		}
		const flate = context.flateStream(gray);
		const next = dict.clone(context);
		for (const key of ['Filter', 'DecodeParms', 'Length', 'DL', 'Decode']) next.delete(name(key));
		next.set(name('ColorSpace'), name('DeviceGray'));
		next.set(name('BitsPerComponent'), PDFNumber.of(8));
		next.set(name('Filter'), name('FlateDecode'));
		context.assign(ref, PDFRawStream.of(next, flate.contents));
		report.images++;
		return;
	}
	if (decoded.rest.length === 1 && decoded.rest[0]!.filter === 'DCTDecode' && codec && kind === 'rgb') {
		const picture = await codec.decodeJpeg(decoded.data);
		if (!picture || picture.width !== width || picture.height !== height) {
			report.kept.add('some images');
			return;
		}
		gray = new Uint8Array(width * height);
		const { rgba } = picture;
		for (let p = 0, i = 0; p < gray.length; p++, i += 4)
			gray[p] = Math.round(luma(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!));
		const jpeg = await codec.encodeGrayJpeg(gray, width, height, 85);
		const next = dict.clone(context);
		for (const key of ['Filter', 'DecodeParms', 'Length', 'DL', 'Decode']) next.delete(name(key));
		next.set(name('ColorSpace'), name('DeviceGray'));
		next.set(name('BitsPerComponent'), PDFNumber.of(8));
		next.set(name('Filter'), name('DCTDecode'));
		context.assign(ref, PDFRawStream.of(next, jpeg));
		report.images++;
		return;
	}
	report.kept.add('some images');
}

// ----- Walking the document -----

function streamBytes(stream: PDFObject | undefined): Uint8Array | undefined {
	if (stream instanceof PDFRawStream) {
		try {
			return decodePDFRawStream(stream).decode();
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** Grey a content stream object in place (decoding its filters and writing it back deflated). */
function grayStreamObject(
	context: PDFContext,
	ref: PDFRef | undefined,
	stream: PDFRawStream,
	resources: PDFDict | undefined,
	report: GrayReport,
): void {
	const bytes = streamBytes(stream);
	if (!bytes) return;
	const spaces = deref(context, resources?.get(name('ColorSpace')));
	const spaceOf = (n: string) =>
		spaces instanceof PDFDict ? spaceKind(context, spaces.get(name(n))) : ('other' as SpaceKind);
	const out = grayContent(bytes, spaceOf, report);
	if (!out) return;
	const next = stream.dict.clone(context);
	for (const key of ['Filter', 'DecodeParms', 'Length', 'DL']) next.delete(name(key));
	next.set(name('Filter'), name('FlateDecode'));
	const replacement = PDFRawStream.of(next, context.flateStream(out).contents);
	if (ref) context.assign(ref, replacement);
}

/**
 * Grey a whole document in place. Content streams are found from the pages, their form
 * XObjects, tiling patterns and annotation appearances; images and palettes are greyed
 * wherever they are.
 */
export async function grayDocument(doc: PDFDocument, codec: GrayCodec | null): Promise<GrayReport> {
	const context = doc.context;
	const report: GrayReport = { colours: 0, images: 0, kept: new Set() };
	const seen = new Set<string>();
	const indexedDone = new Set<PDFObject>();

	const visitResources = (resources: PDFDict | undefined) => {
		if (!resources) return;
		// Palettes of indexed colour spaces used for vector colours.
		const spaces = deref(context, resources.get(name('ColorSpace')));
		if (spaces instanceof PDFDict) for (const [, s] of spaces.entries()) grayIndexed(context, s, indexedDone);
		for (const key of ['XObject', 'Pattern']) {
			const dict = deref(context, resources.get(name(key)));
			if (!(dict instanceof PDFDict)) continue;
			for (const [, value] of dict.entries()) {
				if (!(value instanceof PDFRef) || seen.has(value.tag)) continue;
				const obj = context.lookup(value);
				if (!(obj instanceof PDFRawStream)) {
					if (key === 'Pattern' && obj instanceof PDFDict) report.kept.add('gradients');
					continue;
				}
				const subtype = obj.dict.lookup(name('Subtype'));
				const isForm = subtype === name('Form');
				const isTiling = key === 'Pattern' && integer(obj.dict.lookup(name('PatternType'))) === 1;
				if (!isForm && !isTiling) continue;
				seen.add(value.tag);
				const own = deref(context, obj.dict.get(name('Resources')));
				const res = own instanceof PDFDict ? own : resources;
				visitResources(res);
				grayStreamObject(context, value, obj, res, report);
			}
		}
	};

	for (const page of doc.getPages()) {
		const node = page.node;
		const resources = node.Resources();
		visitResources(resources);
		const contents = node.get(name('Contents'));
		const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
		for (const r of refs) {
			if (!(r instanceof PDFRef) || seen.has(r.tag)) continue;
			seen.add(r.tag);
			const obj = context.lookup(r);
			if (obj instanceof PDFRawStream) grayStreamObject(context, r, obj, resources, report);
		}
		// Annotation appearances (form fields, stamps, highlights).
		const annots = deref(context, node.get(name('Annots')));
		if (annots instanceof PDFArray) {
			for (const a of annots.asArray()) {
				const annot = deref(context, a);
				if (!(annot instanceof PDFDict)) continue;
				for (const key of ['C', 'IC']) {
					const c = deref(context, annot.get(name(key)));
					if (c instanceof PDFArray && c.size() === 3) {
						const v = c.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0));
						const l = luma(v[0]!, v[1]!, v[2]!);
						annot.set(name(key), context.obj([l, l, l]));
					}
				}
				const ap = deref(context, annot.get(name('AP')));
				if (!(ap instanceof PDFDict)) continue;
				for (const [, state] of ap.entries()) {
					const entries =
						state instanceof PDFRef
							? [state]
							: deref(context, state) instanceof PDFDict
								? (deref(context, state) as PDFDict).values()
								: [];
					for (const s of entries) {
						if (!(s instanceof PDFRef) || seen.has(s.tag)) continue;
						const obj = context.lookup(s);
						if (!(obj instanceof PDFRawStream)) continue;
						seen.add(s.tag);
						const own = deref(context, obj.dict.get(name('Resources')));
						const res = own instanceof PDFDict ? own : undefined;
						visitResources(res);
						grayStreamObject(context, s, obj, res, report);
					}
				}
			}
		}
	}

	// Images, wherever they are used.
	for (const [ref, obj] of context.enumerateIndirectObjects()) {
		if (obj instanceof PDFRawStream && obj.dict.lookup(name('Subtype')) === name('Image')) {
			await grayImage(context, ref, obj, codec, report, indexedDone);
		}
	}
	return report;
}

export async function grayPdf(
	bytes: Uint8Array,
	codec: GrayCodec | null,
): Promise<{ bytes: Uint8Array; report: GrayReport }> {
	const doc = await loadPdf(bytes);
	const report = await grayDocument(doc, codec);
	return { bytes: await doc.save({ useObjectStreams: true }), report };
}

export function describeReport(report: GrayReport): string[] {
	const lines: string[] = [];
	lines.push(
		`Changed ${report.colours.toLocaleString('en-US')} colour${report.colours === 1 ? '' : 's'} and ${report.images.toLocaleString('en-US')} image${report.images === 1 ? '' : 's'} to grey.`,
	);
	if (report.kept.size)
		lines.push(
			`Some colour may remain (${[...report.kept].join(', ')}). Choose “As images” to make every pixel grey.`,
		);
	return lines;
}
