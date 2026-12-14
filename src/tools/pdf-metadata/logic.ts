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
	PDFDict,
	PDFHexString,
	PDFName,
	PDFString,
	type PDFContext,
	type PDFDocument,
	type PDFObject,
} from 'pdf-lib';
import { forEachDict, loadPdf, pruneUnreachable, reachableRefs, removeXmpAndPieceInfo } from '~/lib/pdf';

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
		leftovers: total - reachableRefs(context).size,
		pageCount: doc.getPageCount(),
	};
}

/**
 * What a PDF carries, in a few words for a list of files: "Title, Author, dates, XMP, 1 leftover
 * object", or "no metadata".
 */
export function describeFound(meta: PdfMetadata): string {
	const found: string[] = FIELDS.filter((key) => meta.fields[key].trim());
	if (meta.created || meta.modified) found.push('dates');
	found.push(...meta.otherKeys);
	if (meta.xmp) found.push('XMP');
	if (meta.pieceInfo) found.push('app data');
	if (meta.leftovers) found.push(`${meta.leftovers} leftover object${meta.leftovers === 1 ? '' : 's'}`);
	return found.length ? found.join(', ') : 'no metadata';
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

	removeXmpAndPieceInfo(context);
	// The old information dictionary, the XMP streams and any earlier versions
	// of objects are now unreferenced, so this removes them all.
	pruneUnreachable(context);
	return doc.save();
}
