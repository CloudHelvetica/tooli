/**
 * Decodes HEIC photos in browsers that can't (all but Safari) with heic-to: libheif compiled to
 * WebAssembly (LGPL-3.0). The decoder is about 3 MB, so it loads on first use, only on pages
 * that call this, and runs in a worker. It is bundled with the site: nothing is fetched from
 * anywhere else. Browser only.
 */
import { toBlob } from './files';
import { withPrimaryItem } from './heif';

type HeicTo = typeof import('heic-to/csp');
let decoder: Promise<HeicTo> | undefined;

/** Start loading the decoder (e.g. as soon as a HEIC file is picked). */
export function loadHeicDecoder(): Promise<HeicTo> {
	// The CSP build needs neither eval nor a network connection.
	decoder ??= import('heic-to/csp').catch((err: unknown) => {
		decoder = undefined; // let a later call retry
		throw new Error('The HEIC decoder could not be loaded. Reload the page and try again.', { cause: err });
	});
	return decoder;
}

/**
 * Decode a HEIC/HEIF image to pixels, already rotated as the file asks. Decodes the primary
 * image, or the top-level image `itemId` (see `readHeif`).
 */
export async function decodeHeic(bytes: Uint8Array, itemId?: number): Promise<ImageBitmap> {
	const { heicTo } = await loadHeicDecoder();
	const data = itemId === undefined ? bytes : withPrimaryItem(bytes, itemId);
	try {
		return await heicTo({ blob: toBlob(data, 'image/heic'), type: 'bitmap' });
	} catch (err) {
		// heic-to rejects with strings such as "Error: HEIF image not found".
		const detail = String(err instanceof Error ? err.message : err).replace(/^Error:\s*/, '');
		throw new Error(`This HEIC image could not be decoded (${detail || 'unknown error'}).`);
	}
}
