import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildJpeg, buildTiff, JFIF_APP0, jpegApp1Exif } from '~/lib/testing/images';

/** A JPEG whose EXIF holds a camera, a serial number and a GPS position in San Francisco. */
export function photoJpeg(): Uint8Array {
	const exif = buildTiff({
		image: [
			{ tag: 0x010f, type: 'ascii', value: 'Apple' },
			{ tag: 0x0110, type: 'ascii', value: 'iPhone 15 Pro' },
			{ tag: 0x0112, type: 'short', value: [6] },
		],
		exif: [{ tag: 0xa431, type: 'ascii', value: 'SN-12345' }],
		gps: [
			{ tag: 1, type: 'ascii', value: 'N' },
			{ tag: 2, type: 'rational', value: [37, 1, 46, 1, 2964, 100] },
			{ tag: 3, type: 'ascii', value: 'W' },
			{ tag: 4, type: 'rational', value: [122, 1, 25, 1, 984, 100] },
		],
	});
	return buildJpeg([JFIF_APP0, jpegApp1Exif(exif)]);
}

/** A one-page PDF with a title and author in its info dictionary. */
export async function samplePdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage([200, 200]);
	doc.setTitle('Quarterly numbers');
	doc.setAuthor('Ada Lovelace');
	return doc.save();
}

/**
 * A PDF with one page per text (A4 portrait unless `sizes` says otherwise), each page showing
 * its text; an empty text makes a page with no text, like a scan.
 */
export async function textPdf(texts: string[], sizes: [number, number][] = []): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	texts.forEach((text, i) => {
		const page = doc.addPage(sizes[i] ?? [595.28, 841.89]);
		if (text) page.drawText(text, { x: 72, y: page.getHeight() - 100, size: 14, font });
	});
	doc.setTitle('Sample');
	doc.setAuthor('Ada Lovelace');
	return doc.save();
}

/** A temporary folder with helpers; call `cleanup()` when done. */
export function tempDir() {
	const dir = mkdtempSync(join(tmpdir(), 'tooli-mcp-'));
	return {
		dir,
		path: (name: string) => join(dir, name),
		write: (name: string, data: string | Uint8Array) => {
			const path = join(dir, name);
			writeFileSync(path, data);
			return path;
		},
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}
