/**
 * Read and clean PDF metadata. Pure: works on bytes, no DOM.
 *
 * A PDF keeps metadata in three places: the document information dictionary
 * (Title, Author…), XMP streams attached with /Metadata (on the document and
 * sometimes on pages, images or fonts), and application data in /PieceInfo.
 * Files edited with "incremental saves" also keep old versions of objects
 * that nothing points to any more; they can hold earlier text or metadata.
 */
import {
	PDFArray,
	PDFDict,
	PDFHexString,
	PDFName,
	PDFRef,
	PDFStream,
	PDFString,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { loadPdf } from '~/lib/pdf';

export const FIELDS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer'] as const;
export type Field = (typeof FIELDS)[number];
export type Fields = Record<Field, string>;

const DATE_KEYS = ['CreationDate', 'ModDate'] as const;
const STANDARD_KEYS = new Set<string>([...FIELDS, ...DATE_KEYS, 'Trapped']);

export interface PdfMetadata {
	fields: Fields;
	/** Formatted dates, or '' when absent. */
	created: string;
	modified: string;
	/** Non-standard entries in the information dictionary, e.g. "Company". */
	otherKeys: string[];
	/** How many objects carry an XMP /Metadata stream. */
	xmp: number;
	/** How many objects carry application data (/PieceInfo). */
	pieceInfo: number;
	/** Objects nothing refers to any more (leftovers from earlier edits). */
	leftovers: number;
	pageCount: number;
}

/** "D:20240517134530+02'00'" → "2024-05-17 13:45:30 +02:00"; anything else is returned as is. */
export function formatPdfDate(raw: string): string {
	const m =
		/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz])|([+-])(\d{2})'?(\d{2})?'?)?/.exec(
			raw.trim(),
		);
	if (!m) return raw.trim();
	const [, y, mo = '01', d = '01', h, mi, s, z, sign, oh, om = '00'] = m;
	let out = `${y}-${mo}-${d}`;
	if (h) out += ` ${h}:${mi ?? '00'}:${s ?? '00'}`;
	if (z) out += ' UTC';
	else if (sign && oh) out += ` ${sign}${oh}:${om}`;
	return out;
}

function infoDict(doc: PDFDocument): PDFDict | undefined {
	const info = doc.context.lookup(doc.context.trailerInfo.Info);
	return info instanceof PDFDict ? info : undefined;
}

function textOf(context: PDFContext, value: PDFObject | undefined): string {
	const obj = context.lookup(value);
	if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.decodeText();
	if (obj instanceof PDFName) return obj.decodeText();
	return obj ? obj.toString() : '';
}

/** Visit every dictionary in the file, including stream dictionaries and nested direct ones. */
function forEachDict(context: PDFContext, fn: (dict: PDFDict) => void): void {
	const visit = (obj: PDFObject): void => {
		if (obj instanceof PDFDict) {
			fn(obj);
			for (const [, value] of obj.entries()) visit(value);
		} else if (obj instanceof PDFArray) {
			for (const value of obj.asArray()) visit(value);
		} else if (obj instanceof PDFStream) {
			visit(obj.dict);
		}
	};
	for (const [, obj] of context.enumerateIndirectObjects()) visit(obj);
}

/** Tags ("12 0 R") of every indirect object reachable from the trailer. */
function reachable(context: PDFContext): Set<string> {
	const seen = new Set<string>();
	const { Root, Info, Encrypt } = context.trailerInfo;
	const stack: PDFObject[] = [Root, Info, Encrypt].filter((o): o is PDFObject => o !== undefined);
	while (stack.length) {
		const obj = stack.pop()!;
		if (obj instanceof PDFRef) {
			if (seen.has(obj.tag)) continue;
			seen.add(obj.tag);
			const target = context.lookup(obj);
			if (target) stack.push(target);
		} else if (obj instanceof PDFDict) {
			for (const [, value] of obj.entries()) stack.push(value);
		} else if (obj instanceof PDFArray) {
			stack.push(...obj.asArray());
		} else if (obj instanceof PDFStream) {
			stack.push(obj.dict);
		}
	}
	return seen;
}

/** Delete every indirect object that nothing refers to. Returns how many were removed. */
function pruneUnreachable(context: PDFContext): number {
	const keep = reachable(context);
	let removed = 0;
	for (const [ref] of context.enumerateIndirectObjects()) {
		if (!keep.has(ref.tag)) {
			context.delete(ref);
			removed++;
		}
	}
	return removed;
}

function countKey(context: PDFContext, key: string): number {
	const name = PDFName.of(key);
	let count = 0;
	forEachDict(context, (dict) => {
		if (dict.has(name)) count++;
	});
	return count;
}

/** Read everything the tool shows about a PDF's metadata. */
export async function readMetadata(bytes: Uint8Array): Promise<PdfMetadata> {
	const doc = await loadPdf(bytes);
	const { context } = doc;
	const info = infoDict(doc);
	const get = (key: string) => (info ? textOf(context, info.get(PDFName.of(key))) : '');
	const fields = Object.fromEntries(FIELDS.map((key) => [key, get(key)])) as Fields;
	const otherKeys = info
		? info
				.keys()
				.map((k) => k.decodeText())
				.filter((k) => !STANDARD_KEYS.has(k))
		: [];
	const total = context.enumerateIndirectObjects().length;
	return {
		fields,
		created: get('CreationDate') && formatPdfDate(get('CreationDate')),
		modified: get('ModDate') && formatPdfDate(get('ModDate')),
		otherKeys,
		xmp: countKey(context, 'Metadata'),
		pieceInfo: countKey(context, 'PieceInfo'),
		leftovers: total - reachable(context).size,
		pageCount: doc.getPageCount(),
	};
}

export interface CleanOptions {
	/** Keep CreationDate and ModDate in the information dictionary. */
	keepDates?: boolean;
}

/**
 * Save a copy whose information dictionary holds only the non-empty `fields`
 * (and the dates, if asked), with every XMP stream, /PieceInfo entry and
 * unreferenced leftover object removed.
 */
export async function cleanPdf(
	bytes: Uint8Array,
	fields: Partial<Fields>,
	options: CleanOptions = {},
): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	const { context } = doc;
	const old = infoDict(doc);

	const info = new Map<string, PDFObject>();
	for (const key of FIELDS) {
		const value = fields[key]?.trim();
		if (value) info.set(key, PDFHexString.fromText(value));
	}
	if (options.keepDates && old) {
		for (const key of DATE_KEYS) {
			const value = old.get(PDFName.of(key));
			if (value) info.set(key, value);
		}
	}
	if (info.size) {
		const dict = context.obj({});
		for (const [key, value] of info) dict.set(PDFName.of(key), value);
		context.trailerInfo.Info = context.register(dict);
	} else {
		delete context.trailerInfo.Info;
	}

	const metadata = PDFName.of('Metadata');
	const pieceInfo = PDFName.of('PieceInfo');
	forEachDict(context, (dict) => {
		dict.delete(metadata);
		dict.delete(pieceInfo);
	});
	// The old information dictionary, the XMP streams and any earlier versions
	// of objects are now unreferenced, so this removes them all.
	pruneUnreachable(context);
	return doc.save();
}
