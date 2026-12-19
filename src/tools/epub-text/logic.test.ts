import { describe, expect, it } from 'vitest';
import { bytesSource } from '~/lib/unzip';
import { createZip } from '~/lib/zip';
import { bookMarkdown, chapterMarkdown, markdownToText, readEpub, resolvePath, wordCount } from './logic';

const enc = (s: string) => new TextEncoder().encode(s);

function epub(files: Record<string, string>): Uint8Array {
	return createZip(Object.entries(files).map(([name, text]) => ({ name, data: enc(text) })));
}

const CONTAINER = `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
const OPF = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>A Small Book</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
const NAV = `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">One &amp; Only</a></li><li><a href="text/ch2.xhtml#start">Two</a></li></ol></nav></body></html>`;
const CH1 = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body><h1>Chapter One</h1><p>It was a <em>dark</em> night. <a href="ch2.xhtml">Next</a></p><img src="a.png" alt="A map"/></body></html>`;
const CH2 = `<html><body><h2>Chapter Two</h2><p>The <strong>end</strong>.</p></body></html>`;

describe('epub-text', () => {
	it('resolves paths', () => {
		expect(resolvePath('OEBPS/content.opf', 'text/ch1.xhtml#x')).toBe('OEBPS/text/ch1.xhtml');
		expect(resolvePath('OEBPS/text/nav.xhtml', '../images/a%20b.png')).toBe('OEBPS/images/a b.png');
	});
	it('reads an EPUB 3 book in spine order', async () => {
		const book = await readEpub(
			bytesSource(
				epub({
					mimetype: 'application/epub+zip',
					'META-INF/container.xml': CONTAINER,
					'OEBPS/content.opf': OPF,
					'OEBPS/nav.xhtml': NAV,
					'OEBPS/text/ch1.xhtml': CH1,
					'OEBPS/text/ch2.xhtml': CH2,
				}),
			),
		);
		expect(book.meta.title).toBe('A Small Book');
		expect(book.meta.authors).toEqual(['Ada Lovelace']);
		expect(book.chapters.map((c) => c.title)).toEqual(['One & Only', 'Two']);
		expect(book.chapters[0]!.markdown).toBe(
			'# Chapter One\n\nIt was a _dark_ night. Next\n\n_(Picture: A map)_',
		);
		const md = bookMarkdown(book);
		expect(md.startsWith('# A Small Book\n\n_Ada Lovelace_\n\n---\n\n## Chapter One')).toBe(true);
		expect(md).toContain('### Chapter Two');
		const text = markdownToText(md);
		expect(text).toContain('CHAPTER ONE');
		expect(text).toContain('It was a dark night.');
		expect(text).toContain('The end.');
		expect(wordCount(text)).toBeGreaterThan(10);
	});
	it('reads EPUB 2 NCX titles', async () => {
		const opf = OPF.replace(' properties="nav"', '')
			.replace(
				'id="nav" href="nav.xhtml" media-type="application/xhtml+xml"',
				'id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"',
			)
			.replace('<spine>', '<spine toc="ncx">');
		const ncx = `<ncx><navMap><navPoint id="p1"><navLabel><text>First</text></navLabel><content src="text/ch1.xhtml"/></navPoint></navMap></ncx>`;
		const book = await readEpub(
			bytesSource(
				epub({
					'META-INF/container.xml': CONTAINER,
					'OEBPS/content.opf': opf,
					'OEBPS/toc.ncx': ncx,
					'OEBPS/text/ch1.xhtml': CH1,
					'OEBPS/text/ch2.xhtml': CH2,
				}),
			),
		);
		expect(book.chapters.map((c) => c.title)).toEqual(['First', 'Chapter Two']);
	});
	it('explains failures', async () => {
		await expect(readEpub(bytesSource(enc('not a zip')))).rejects.toThrow(/isn't an EPUB/);
		await expect(readEpub(bytesSource(epub({ 'a.txt': 'x' })))).rejects.toThrow(
			/missing META-INF\/container.xml/,
		);
		await expect(
			readEpub(
				bytesSource(
					epub({
						'META-INF/container.xml': CONTAINER,
						'META-INF/encryption.xml':
							'<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>',
					}),
				),
			),
		).rejects.toThrow(/DRM/);
	});
	it('converts chapter markup', () => {
		expect(chapterMarkdown('<p>Hi <a href="https://x.test">there</a></p>')).toBe(
			'Hi [there](https://x.test)',
		);
	});
});
