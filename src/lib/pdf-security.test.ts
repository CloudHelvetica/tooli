import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFPageLeaf,
	PDFRawStream,
	PDFString,
	StandardFonts,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { loadPdf } from './pdf';
import { ALL_PERMISSIONS, permissionValue, type Permission } from './pdf-crypt';
import {
	encryptPdf,
	isSigned,
	loadAnyPdf,
	restrictions,
	saveDecrypted,
	stringBytes,
	stringObject,
	WRONG_PASSWORD,
	type ProtectOptions,
} from './pdf-security';
import { viewPages } from './testing/pdfjs';

// The fixtures in ./fixtures were made by other software (qpdf through pikepdf, LibreOffice, and
// hand-assembled files checked with qpdf): see fixtures/make-fixtures.py for how. Unless noted,
// the user password is "user-pass" and the owner password "owner-pass".
const fixture = (file: string) =>
	new Uint8Array(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

async function loadEncrypted(bytes: Uint8Array) {
	const loaded = await loadAnyPdf(bytes);
	if (!loaded.encrypted) throw new Error('expected an encrypted PDF');
	return loaded.pdf;
}

/** Decrypt, save and read back as an ordinary PDF. */
async function unlock(bytes: Uint8Array, password: string) {
	const { doc, access } = await (await loadEncrypted(bytes)).decrypt(password);
	const out = await saveDecrypted(doc);
	return { out, access, doc: await loadPdf(out) };
}

function attachments(doc: PDFDocument): string[] {
	const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
	const files = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
	const list = files?.lookupMaybe(PDFName.of('Names'), PDFArray);
	const out: string[] = [];
	for (let i = 1; list && i < list.size(); i += 2) {
		const spec = list.lookup(i, PDFDict);
		const stream = spec.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F')) as PDFRawStream;
		out.push(new TextDecoder().decode(decodePDFRawStream(stream).decode()));
	}
	return out;
}

function annotationText(doc: PDFDocument): string | undefined {
	const annots = doc.getPage(0).node.Annots();
	const contents = annots?.lookup(0, PDFDict).lookup(PDFName.of('Contents'));
	return contents instanceof PDFString || contents instanceof PDFHexString
		? contents.decodeText()
		: undefined;
}

/** A page's content streams, decoded and joined. */
function pageContent(page: PDFPageLeaf): string {
	const contents = page.Contents();
	const parts =
		contents instanceof PDFArray ? contents.asArray().map((ref) => page.context.lookup(ref)) : [contents];
	return parts
		.map((part) => new TextDecoder('latin1').decode(decodePDFRawStream(part as PDFRawStream).decode()))
		.join('\n');
}

function metadataText(doc: PDFDocument): string {
	const stream = doc.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream;
	return new TextDecoder().decode(decodePDFRawStream(stream).decode());
}

// Printing at low resolution and filling forms; no copying, editing, comments or page assembly.
const RESTRICTED: Permission[] = ['print', 'fillForms', 'accessibility'];

describe('unlocking PDFs that qpdf encrypted', () => {
	const cases = [
		['r2-rc4-40', 'RC4 40-bit', 'RC4 40-bit', 2],
		['r3-rc4-128', 'RC4 128-bit', 'RC4 128-bit', 3],
		['r4-rc4-128', 'RC4 128-bit crypt filters', 'RC4 128-bit', 4],
		['r4-aes-128', 'AES-128', 'AES-128', 4],
		['r5-aes-256', 'AES-256 R5', 'AES-256', 5],
		['r6-aes-256', 'AES-256 R6', 'AES-256', 6],
	] as const;
	for (const [name, label, cipher, revision] of cases)
		for (const suffix of ['', '-objstm']) {
			it(`decrypts ${name}${suffix} with the user or the owner password`, async () => {
				const bytes = fixture(`${name}${suffix}.pdf`);
				const pdf = await loadEncrypted(bytes);
				expect(pdf.info.cipher).toBe(cipher);
				expect(pdf.info.revision).toBe(revision);
				// R2 has no bits for forms or accessibility: printing implies them.
				const allowed = revision === 2 ? ['print', 'printHighQuality'] : RESTRICTED;
				expect([...pdf.info.permissions].sort()).toEqual([...allowed].sort());
				expect(await pdf.check('user-pass')).toBe('user');
				expect(await pdf.check('owner-pass')).toBe('owner');
				expect(await pdf.check('wrong')).toBeNull();
				expect(text(bytes)).toContain('/Encrypt');
				if (suffix) expect(text(bytes)).toContain('/ObjStm');

				for (const [password, access] of [
					['user-pass', 'user'],
					['owner-pass', 'owner'],
				] as const) {
					const result = await unlock(bytes, password);
					expect(result.access).toBe(access);
					expect(text(result.out)).not.toContain('/Encrypt');
					expect(result.doc.getTitle()).toBe(`Tëst ✓ ${label}${suffix}`);
					expect(annotationText(result.doc)).toBe(`Note for ${label}${suffix}`);
					expect(attachments(result.doc)).toEqual([`Attachment for ${label}${suffix}`]);
					// An independent reader sees the page.
					const [page] = await viewPages(result.out);
					expect(page!.text).toBe(`Encrypted with ${label}${suffix}`);
				}
			});
		}
});

describe('other encrypted PDFs', () => {
	it('unlocks a LibreOffice export with either password', async () => {
		const bytes = fixture('libreoffice-rc4-128.pdf');
		const pdf = await loadEncrypted(bytes);
		expect(pdf.info.cipher).toBe('RC4 128-bit');
		expect(pdf.info.permissions.has('copy')).toBe(false);
		expect(pdf.info.permissions.has('print')).toBe(true);
		for (const [password, access] of [
			['lo-user', 'user'],
			['lo-owner', 'owner'],
		] as const) {
			const result = await unlock(bytes, password);
			expect(result.access).toBe(access);
			expect((await viewPages(result.out))[0]!.text.trim()).toBe('LibreOffice');
		}
		await expect((await loadEncrypted(bytes)).decrypt('user-pass')).rejects.toThrow(WRONG_PASSWORD);
	});

	it('removes owner-password restrictions without a password', async () => {
		for (const [file, label] of [
			['r6-owner-only.pdf', 'owner password only'],
			['r3-owner-only.pdf', 'RC4 owner password only'],
		]) {
			const pdf = await loadEncrypted(fixture(file!));
			expect(await pdf.check('')).toBe('user');
			expect(restrictions(pdf.info).sort()).toEqual(
				[...ALL_PERMISSIONS].filter((p) => p !== 'accessibility').sort(),
			);
			const result = await unlock(fixture(file!), '');
			expect(result.access).toBe('user');
			expect(text(result.out)).not.toContain('/Encrypt');
			expect((await viewPages(result.out))[0]!.text).toBe(`Encrypted with ${label}`);
			expect((await unlock(fixture(file!), 'owner-pass')).access).toBe('owner');
		}
	});

	it('keeps metadata readable when /EncryptMetadata is false', async () => {
		for (const [file, label] of [
			['r4-aes-128-plain-metadata.pdf', 'AES-128 plain metadata'],
			['r6-aes-256-plain-metadata.pdf', 'AES-256 plain metadata'],
		]) {
			const bytes = fixture(file!);
			// Readable in the encrypted file…
			expect(text(bytes)).toContain(`XMP title for ${label}`);
			const pdf = await loadEncrypted(bytes);
			expect(pdf.info.plainMetadata).toBe(true);
			// …and still intact after decrypting the rest (the key derivation differs too).
			const result = await unlock(bytes, 'user-pass');
			expect(metadataText(result.doc)).toContain(`XMP title for ${label}`);
			expect(result.doc.getTitle()).toBe(`Tëst ✓ ${label}`);
			expect((await viewPages(result.out))[0]!.text).toBe(`Encrypted with ${label}`);
		}
	});

	it('accepts non-ASCII passwords, however they are typed', async () => {
		for (const password of ['café', 'café']) {
			const result = await unlock(fixture('r4-latin1-password.pdf'), password);
			expect(result.doc.getTitle()).toBe('Tëst ✓ a Latin-1 password');
		}
		for (const password of ['pässwörd ✓', 'pässwörd ✓']) {
			const result = await unlock(fixture('r6-unicode-password.pdf'), password);
			expect(result.doc.getTitle()).toBe('Tëst ✓ a Unicode password');
		}
	});

	it('follows crypt filters: /Identity, named filters per stream, /StrF and /EFF', async () => {
		const pages = ['Second stream: identity crypt filter', 'Third stream: named RC4 crypt filter'];
		for (const [file, label] of [
			['r4-crypt-filters.pdf', 'crypt filters'],
			['r4-identity-strings.pdf', 'plain strings'],
			['r4-attachments-only.pdf', 'encrypted attachments'],
		]) {
			const pdf = await loadEncrypted(fixture(file!));
			expect(pdf.info.attachmentsOnly).toBe(file === 'r4-attachments-only.pdf');
			const result = await unlock(fixture(file!), 'user-pass');
			expect((await viewPages(result.out))[0]!.text).toBe([`Encrypted with ${label}`, ...pages].join('\n'));
			expect(result.doc.getTitle()).toBe(`Title for ${label}`);
			expect(attachments(result.doc)).toEqual([`Attachment for ${label}`]);
			// The /Crypt filters are gone with the encryption.
			expect(text(result.out)).not.toMatch(/\/Crypt\b/);
		}
	});

	it('says clearly when a password is wrong, and can be tried again', async () => {
		const pdf = await loadEncrypted(fixture('r6-aes-256-objstm.pdf'));
		await expect(pdf.decrypt('nope')).rejects.toThrow(WRONG_PASSWORD);
		await expect(pdf.decrypt('')).rejects.toThrow(WRONG_PASSWORD);
		const { access } = await pdf.decrypt('user-pass');
		expect(access).toBe('user');
		await expect(pdf.decrypt('user-pass')).rejects.toThrow(/already/);
	});

	it('explains encryption it cannot remove', async () => {
		const swap = (bytes: Uint8Array, from: string, to: string) =>
			new Uint8Array(Buffer.from(text(bytes).replace(from, to), 'latin1'));
		const r6 = fixture('r6-aes-256.pdf');
		await expect(
			loadAnyPdf(swap(r6, '/Filter /Standard', '/Filter /Adobe.PubSec /SubFilter /adbe.pkcs7.s5')),
		).rejects.toThrow(/certificates/);
		await expect(loadAnyPdf(swap(r6, '/Filter /Standard', '/Filter /Custom.Handler'))).rejects.toThrow(
			/Custom\.Handler/,
		);
		await expect(loadAnyPdf(swap(r6, '/CFM /AESV3', '/CFM /AESV9'))).rejects.toThrow(/AESV9/);
		await expect(loadAnyPdf(swap(r6, '/V 5', '/V 3'))).rejects.toThrow(/unknown kind of encryption/);
		await expect(loadAnyPdf(new TextEncoder().encode('not a pdf'))).rejects.toThrow(/valid PDF/);
	});
});

describe('loading unencrypted PDFs', () => {
	it('loads them as pdf-lib does, object streams included', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([300, 300]).drawText('Plain', { font: await doc.embedFont(StandardFonts.Helvetica) });
		doc.setTitle('Plain title');
		const loaded = await loadAnyPdf(await doc.save({ useObjectStreams: true }));
		expect(loaded.encrypted).toBe(false);
		if (!loaded.encrypted) {
			expect(loaded.doc.getTitle()).toBe('Plain title');
			expect(loaded.doc.getPageCount()).toBe(1);
		}
	});

	it('lets later revisions replace objects, in or out of object streams', async () => {
		// Object 4 (the Info dictionary) is in an object stream in one revision and a plain
		// object in the other; whichever comes later in the file wins, as pdf-lib has it.
		const head =
			'%PDF-1.7\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n' +
			'2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n' +
			'3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 100 100]>> endobj\n';
		const objectStream = (title: string) => {
			const body = `<</Title (${title})>>`;
			return `5 0 obj <</Type /ObjStm /N 1 /First 4 /Length ${4 + body.length}>>\nstream\n4 0 ${body}\nendstream endobj\n`;
		};
		const plain = (title: string) => `4 0 obj <</Title (${title})>> endobj\n`;
		const trailer = 'trailer <</Root 1 0 R /Info 4 0 R /Size 6>>\n%%EOF\n';
		const title = async (source: string) => {
			const loaded = await loadAnyPdf(new TextEncoder().encode(source));
			return loaded.encrypted ? undefined : loaded.doc.getTitle();
		};
		expect(await title(head + objectStream('old') + trailer + plain('new') + trailer)).toBe('new');
		expect(await title(head + plain('old') + trailer + objectStream('new') + trailer)).toBe('new');
	});
});

describe('strings', () => {
	it('reads literal and hex strings byte for byte', () => {
		expect(stringBytes(PDFString.of('a\\(b\\)\\\\c\\n\\101\\7x'))).toEqual(
			new Uint8Array([97, 40, 98, 41, 92, 99, 10, 65, 7, 120]),
		);
		expect(stringBytes(PDFString.of('line\\\r\nnext'))).toEqual(new TextEncoder().encode('linenext'));
		expect(stringBytes(PDFHexString.of('48 65\n6c6c 6f7'))).toEqual(
			new Uint8Array([72, 101, 108, 108, 111, 112]),
		);
	});

	it('writes plain text as literal strings and anything else as hex', () => {
		expect(stringObject(new TextEncoder().encode('a (b) \\')).toString()).toBe('(a \\(b\\) \\\\)');
		expect(stringObject(new Uint8Array([0, 255])).toString()).toBe('<00ff>');
		for (const bytes of [new Uint8Array([1, 40, 41, 92, 200]), new TextEncoder().encode('x(y)\\z')])
			expect(stringBytes(stringObject(bytes))).toEqual(bytes);
	});
});

// ----- Encrypting -----

type PdfJs = typeof import('pdfjs-dist');
const pdfjs = () => import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as Promise<PdfJs>;

/** Open with PDF.js: the text of page 1 and the permissions, or the password error code. */
async function readWithPdfJs(bytes: Uint8Array, password?: string) {
	const lib = await pdfjs();
	const task = lib.getDocument({ data: bytes.slice(), password, verbosity: 0, useSystemFonts: false });
	try {
		const doc = await task.promise;
		const page = await doc.getPage(1);
		const content = await page.getTextContent();
		const permissions = await doc.getPermissions();
		const { info, metadata } = await doc.getMetadata();
		return {
			text: content.items.map((item) => ('str' in item ? item.str : '')).join(''),
			permissions: permissions ? [...permissions].sort((a, b) => a - b) : null,
			title: (info as { Title?: string }).Title,
			xmpTitle: metadata?.get('dc:title'),
		};
	} catch (err) {
		return { error: (err as { code?: number }).code };
	} finally {
		await task.destroy();
	}
}

async function sample(): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false });
	const font = await doc.embedFont(StandardFonts.Helvetica);
	doc.addPage([400, 300]).drawText('Quarterly figures (draft)', { x: 40, y: 200, size: 14, font });
	doc.addPage([400, 300]).drawText('Page two', { x: 40, y: 200, size: 14, font });
	doc.setTitle('Secret plans ✓');
	doc.setSubject('Confidential subject');
	return doc.save({ useObjectStreams: true });
}

const PROTECT: ProtectOptions = {
	userPassword: 'open sesame',
	ownerPassword: 'master key',
	permissions: permissionValue(['print', 'accessibility']),
	encryptMetadata: true,
};

async function protect(options: Partial<ProtectOptions> = {}, source?: Uint8Array): Promise<Uint8Array> {
	const doc = await loadPdf(source ?? (await sample()));
	return encryptPdf(doc, { ...PROTECT, ...options });
}

const PDFJS_FLAGS: Record<Permission, number> = {
	print: 0x04,
	modify: 0x08,
	copy: 0x10,
	annotate: 0x20,
	fillForms: 0x100,
	accessibility: 0x200,
	assemble: 0x400,
	printHighQuality: 0x800,
};

describe('encryptPdf', () => {
	it('writes AES-256 (R6) that PDF.js opens only with a password, with the permissions set', async () => {
		const bytes = await protect();
		const raw = text(bytes);
		expect(raw).toMatch(/\/V 5/);
		expect(raw).toMatch(/\/R 6/);
		expect(raw).toMatch(/\/CFM \/AESV3/);
		expect(raw).toMatch(/\/ID \[/);
		expect(raw).toMatch(/\/ExtensionLevel 8/);
		// Every string and stream is encrypted, and object streams are written out.
		expect(raw).not.toContain('Secret plans');
		expect(raw).not.toContain('Confidential');
		expect(raw).not.toContain('/ObjStm');
		expect(raw).not.toContain('/FlateDecode>>\nstream\nx');

		expect(await readWithPdfJs(bytes)).toEqual({ error: 1 }); // NEED_PASSWORD
		expect(await readWithPdfJs(bytes, 'wrong')).toEqual({ error: 2 }); // INCORRECT_PASSWORD
		const asUser = await readWithPdfJs(bytes, 'open sesame');
		expect(asUser).toMatchObject({ text: 'Quarterly figures (draft)', title: 'Secret plans ✓' });
		expect(asUser.permissions).toEqual([PDFJS_FLAGS.print, PDFJS_FLAGS.accessibility]);
		expect(await readWithPdfJs(bytes, 'master key')).toMatchObject({ text: 'Quarterly figures (draft)' });
		await expect(loadPdf(bytes)).rejects.toThrow(/encrypted/);
	});

	it('round-trips: unlocking gives back the same pages and text', async () => {
		const source = await sample();
		const original = await loadPdf(source);
		const bytes = await protect({}, source);
		for (const [password, access] of [
			['open sesame', 'user'],
			['master key', 'owner'],
		] as const) {
			const result = await unlock(bytes, password);
			expect(result.access).toBe(access);
			expect(result.doc.getTitle()).toBe('Secret plans ✓');
			expect(result.doc.getSubject()).toBe('Confidential subject');
			expect(result.doc.getPageCount()).toBe(2);
			for (const [i, page] of result.doc.getPages().entries())
				expect(pageContent(page.node)).toEqual(pageContent(original.getPage(i).node));
			expect((await viewPages(result.out)).map((p) => p.text)).toEqual([
				'Quarterly figures (draft)',
				'Page two',
			]);
		}
	});

	it('lets anyone open it when there is no user password, keeping the restrictions', async () => {
		const bytes = await protect({ userPassword: '', permissions: permissionValue([]) });
		const read = await readWithPdfJs(bytes);
		expect(read).toMatchObject({ text: 'Quarterly figures (draft)' });
		expect(read.permissions).toEqual([]);
		const pdf = await loadEncrypted(bytes);
		expect(pdf.info.permissions.size).toBe(0);
		expect(await pdf.check('')).toBe('user');
		expect(await pdf.check('master key')).toBe('owner');
	});

	it('maps every permission to the bit readers check', async () => {
		for (const permission of ALL_PERMISSIONS) {
			const allowed: Permission[] = permission === 'printHighQuality' ? ['print', permission] : [permission];
			const read = await readWithPdfJs(
				await protect({ userPassword: '', permissions: permissionValue(allowed) }),
			);
			expect(read.permissions).toEqual(allowed.map((p) => PDFJS_FLAGS[p]).sort((a, b) => a - b));
		}
	});

	it('leaves the XMP metadata readable when asked', async () => {
		const doc = await loadPdf(await sample());
		const xmp =
			'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Searchable title</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
		const stream = doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' });
		doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
		const bytes = await encryptPdf(doc, { ...PROTECT, encryptMetadata: false });
		expect(text(bytes)).toContain('Searchable title');
		expect(text(bytes)).toMatch(/\/EncryptMetadata false/);
		expect(text(bytes)).not.toContain('Secret plans');
		expect(await readWithPdfJs(bytes, 'open sesame')).toMatchObject({
			text: 'Quarterly figures (draft)',
			title: 'Secret plans ✓',
			xmpTitle: 'Searchable title',
		});
		const pdf = await loadEncrypted(bytes);
		expect(pdf.info.plainMetadata).toBe(true);
		const result = await unlock(bytes, 'open sesame');
		expect(metadataText(result.doc)).toContain('Searchable title');
	});

	it('re-protects a decrypted PDF with new passwords', async () => {
		const pdf = await loadEncrypted(fixture('r4-aes-128-objstm.pdf'));
		const { doc } = await pdf.decrypt('owner-pass');
		const bytes = await encryptPdf(doc, { ...PROTECT, permissions: permissionValue(ALL_PERMISSIONS) });
		expect(await readWithPdfJs(bytes, 'open sesame')).toMatchObject({
			text: 'Encrypted with AES-128-objstm',
			title: 'Tëst ✓ AES-128-objstm',
		});
		expect(await readWithPdfJs(bytes, 'user-pass')).toEqual({ error: 2 });
		const result = await unlock(bytes, 'master key');
		expect(attachments(result.doc)).toEqual(['Attachment for AES-128-objstm']);
		expect(annotationText(result.doc)).toBe('Note for AES-128-objstm');
	});

	it('spots signed documents', async () => {
		const doc = await loadPdf(await sample());
		expect(isSigned(doc.context)).toBe(false);
		doc.context.register(
			doc.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: PDFHexString.of('00') }),
		);
		expect(isSigned(doc.context)).toBe(true);
	});
});

// Poppler, where it is installed, is another independent reader.
const poppler = (() => {
	try {
		execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

describe.skipIf(!poppler)('Poppler reads protected PDFs', () => {
	const run = (tool: string, args: string[], bytes: Uint8Array) => {
		const dir = mkdtempSync(join(tmpdir(), 'pdf-security-'));
		try {
			const file = join(dir, 'in.pdf');
			writeFileSync(file, bytes);
			return execFileSync(tool, [...args, file, ...(tool === 'pdftotext' ? ['-'] : [])], {
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
			});
		} finally {
			rmSync(dir, { recursive: true });
		}
	};

	it('with the user or owner password, reporting the permissions', async () => {
		const bytes = await protect({ permissions: permissionValue(['print', 'printHighQuality', 'annotate']) });
		const info = run('pdfinfo', ['-upw', 'open sesame'], bytes);
		expect(info).toMatch(/Encrypted:\s+yes \(print:yes copy:no change:no addNotes:yes algorithm:AES-256\)/);
		expect(info).toMatch(/Title:\s+Secret plans ✓/);
		expect(run('pdfinfo', ['-opw', 'master key'], bytes)).toMatch(/Encrypted:\s+yes/);
		expect(run('pdftotext', ['-upw', 'open sesame'], bytes)).toContain('Quarterly figures (draft)');
		expect(run('pdftotext', ['-opw', 'master key'], bytes)).toContain('Page two');
		expect(() => run('pdfinfo', ['-upw', 'wrong'], bytes)).toThrow();
	});

	it('without a password when there is no user password', async () => {
		const bytes = await protect({ userPassword: '', permissions: permissionValue(['copy']) });
		expect(run('pdfinfo', [], bytes)).toMatch(/print:no copy:yes change:no addNotes:no algorithm:AES-256/);
		expect(run('pdftotext', [], bytes)).toContain('Quarterly figures (draft)');
	});

	it('with a Unicode password', async () => {
		const bytes = await protect({ userPassword: 'pässwörd ✓' });
		expect(run('pdftotext', ['-upw', 'pässwörd ✓'], bytes)).toContain('Quarterly figures (draft)');
	});
});
