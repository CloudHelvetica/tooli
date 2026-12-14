/**
 * Shared helpers for the PDF tools that use pdf-lib: loading with friendly
 * errors and object-graph cleaning. Pure — works in the browser and in Node tests.
 */
import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFRef,
	PDFStream,
	type PDFContext,
	type PDFObject,
} from 'pdf-lib';
import { ENCRYPTED_MESSAGE, INVALID_MESSAGE } from './pdf-pages';

// Page lists and messages live in ./pdf-pages, so pages that never load pdf-lib can use them.
export * from './pdf-pages';

/**
 * Load a PDF without letting pdf-lib touch its metadata. Throws an Error with
 * a readable message for encrypted or unreadable files.
 */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
	let doc: PDFDocument;
	try {
		doc = await PDFDocument.load(bytes, { updateMetadata: false });
	} catch (err) {
		// pdf-lib's error classes are compiled to ES5, so `instanceof EncryptedPDFError`
		// is always false: recognise the error by its message instead.
		const message = err instanceof Error ? err.message : '';
		throw new Error(/\bis encrypted\b/.test(message) ? ENCRYPTED_MESSAGE : INVALID_MESSAGE);
	}
	let count: number;
	try {
		count = doc.getPageCount();
	} catch {
		// pdf-lib accepts some files with a PDF header but no readable page tree.
		throw new Error(INVALID_MESSAGE);
	}
	if (count === 0) throw new Error('This PDF has no pages.');
	return doc;
}

/** A new, empty PDF with no "pdf-lib" producer, creator or dates stamped on it. */
export function createPdf(): Promise<PDFDocument> {
	return PDFDocument.create({ updateMetadata: false });
}

/** Visit every dictionary in the file, including stream dictionaries and nested direct ones. */
export function forEachDict(context: PDFContext, fn: (dict: PDFDict) => void): void {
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
export function reachableRefs(context: PDFContext): Set<string> {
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

/**
 * Delete every indirect object that nothing refers to any more: leftovers from
 * earlier edits, and whatever the caller just detached. Returns how many were removed.
 */
export function pruneUnreachable(context: PDFContext): number {
	const keep = reachableRefs(context);
	let removed = 0;
	for (const [ref] of context.enumerateIndirectObjects()) {
		if (!keep.has(ref.tag)) {
			context.delete(ref);
			removed++;
		}
	}
	return removed;
}

/** Remove XMP streams (/Metadata) and application data (/PieceInfo) from every dictionary. */
export function removeXmpAndPieceInfo(context: PDFContext): void {
	const metadata = PDFName.of('Metadata');
	const pieceInfo = PDFName.of('PieceInfo');
	forEachDict(context, (dict) => {
		dict.delete(metadata);
		dict.delete(pieceInfo);
	});
}
