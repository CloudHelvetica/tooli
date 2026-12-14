/** Merge PDFs. Pure: works on bytes, no DOM. */
import { createPdf, loadPdf } from '~/lib/pdf';

/** Number of pages in a PDF (throws a readable error for bad or encrypted files). */
export async function countPages(bytes: Uint8Array): Promise<number> {
	return (await loadPdf(bytes)).getPageCount();
}

/**
 * Copy every page of every file, in order, into a new PDF. Pages keep their
 * content, links and annotations; document-level parts (bookmarks, the
 * interactive form, metadata) are not copied.
 */
export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
	if (files.length === 0) throw new Error('Add at least one PDF.');
	const out = await createPdf();
	for (const [index, bytes] of files.entries()) {
		let source;
		try {
			source = await loadPdf(bytes);
		} catch (err) {
			throw new Error(`File ${index + 1}: ${(err as Error).message}`);
		}
		const copied = await out.copyPages(source, source.getPageIndices());
		for (const page of copied) out.addPage(page);
	}
	return out.save();
}
