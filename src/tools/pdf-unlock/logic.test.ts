import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { loadPdf } from '~/lib/pdf';
import { INVALID_MESSAGE } from '~/lib/pdf-pages';
import { ALL_PERMISSIONS, permissionValue } from '~/lib/pdf-crypt';
import { encryptPdf, loadAnyPdf, WRONG_PASSWORD, type EncryptedPdf } from '~/lib/pdf-security';
import { viewPages } from '~/lib/testing/pdfjs';
import {
	describeEncryption,
	describeUnlock,
	NOT_ENCRYPTED,
	opensWithoutPassword,
	permissionList,
	restrictionsText,
	unlockLoaded,
	unlockPdf,
} from './logic';

// Encrypted by other software (qpdf through pikepdf, and LibreOffice): see
// src/lib/fixtures/make-fixtures.py. User password "user-pass", owner password "owner-pass".
const fixture = (file: string) =>
	new Uint8Array(readFileSync(new URL(`../../lib/fixtures/${file}`, import.meta.url)));

async function encrypted(bytes: Uint8Array): Promise<EncryptedPdf> {
	const loaded = await loadAnyPdf(bytes);
	if (!loaded.encrypted) throw new Error('expected an encrypted PDF');
	return loaded.pdf;
}

const pageText = async (bytes: Uint8Array) => (await viewPages(bytes))[0]!.text;

describe('unlockPdf', () => {
	const cases: [string, string][] = [
		['r2-rc4-40', 'RC4 40-bit'],
		['r3-rc4-128', 'RC4 128-bit'],
		['r4-rc4-128', 'RC4 128-bit crypt filters'],
		['r4-aes-128', 'AES-128'],
		['r5-aes-256', 'AES-256 R5'],
		['r6-aes-256', 'AES-256 R6'],
	];
	for (const [name, label] of cases)
		for (const suffix of ['', '-objstm'])
			it(`removes ${name}${suffix} encryption with either password`, async () => {
				const bytes = fixture(`${name}${suffix}.pdf`);
				for (const [password, access] of [
					['user-pass', 'user'],
					['owner-pass', 'owner'],
				] as const) {
					const result = await unlockPdf(bytes, password);
					expect(result.access).toBe(access);
					expect(result.withoutPassword).toBe(false);
					expect(result.pageCount).toBe(1);
					const doc = await loadPdf(result.bytes);
					expect(doc.context.trailerInfo.Encrypt).toBeUndefined();
					expect(doc.getTitle()).toBe(`Tëst ✓ ${label}${suffix}`);
					expect(await pageText(result.bytes)).toContain(`Encrypted with ${label}${suffix}`);
				}
			});

	it('unlocks a PDF that LibreOffice encrypted', async () => {
		const result = await unlockPdf(fixture('libreoffice-rc4-128.pdf'), 'lo-user');
		expect(result.info.cipher).toBe('RC4 128-bit');
		expect(await pageText(result.bytes)).toContain('LibreOffice');
	});

	it('says so for a wrong password, and takes the right one afterwards', async () => {
		const pdf = await encrypted(fixture('r6-aes-256-objstm.pdf'));
		expect(await opensWithoutPassword(pdf)).toBe(false);
		await expect(unlockLoaded(pdf, 'User-pass')).rejects.toThrow(WRONG_PASSWORD);
		await expect(unlockLoaded(pdf, '')).rejects.toThrow(WRONG_PASSWORD);
		const result = await unlockLoaded(pdf, 'user-pass');
		expect(await pageText(result.bytes)).toContain('Encrypted with AES-256 R6-objstm');
	});

	it('removes restrictions from a PDF without a password to open, ignoring any password typed', async () => {
		for (const [file, label] of [
			['r6-owner-only.pdf', 'owner password only'],
			['r3-owner-only.pdf', 'RC4 owner password only'],
		]) {
			const pdf = await encrypted(fixture(file!));
			expect(await opensWithoutPassword(pdf)).toBe(true);
			const result = await unlockLoaded(pdf, 'not the password');
			expect(result.withoutPassword).toBe(true);
			expect(restrictionsText(result.info)).toBe(
				'Printing, high-quality printing, copying text and images, editing, comments, filling forms and page assembly',
			);
			expect(describeUnlock(result.info, result.access, true)).toMatch(/^This PDF had no password to open/);
			expect(await pageText(result.bytes)).toContain(`Encrypted with ${label}`);
			// PDF.js opens the unlocked copy with every permission.
			const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
			const doc = await pdfjs.getDocument({ data: result.bytes.slice(), verbosity: 0 }).promise;
			expect(await doc.getPermissions()).toBeNull();
			await doc.loadingTask.destroy();
		}
	});

	it('keeps readable XMP metadata readable', async () => {
		const result = await unlockPdf(fixture('r6-aes-256-plain-metadata.pdf'), 'user-pass');
		expect(result.info.plainMetadata).toBe(true);
		const doc = await loadPdf(result.bytes);
		const metadata = doc.catalog.lookup(PDFName.of('Metadata'));
		expect(new TextDecoder().decode((metadata as unknown as { contents: Uint8Array }).contents)).toContain(
			'XMP title for AES-256 plain metadata',
		);
	});

	it('refuses PDFs without encryption and files that are not PDFs', async () => {
		const plain = await PDFDocument.create();
		plain.addPage();
		await expect(unlockPdf(await plain.save(), '')).rejects.toThrow(NOT_ENCRYPTED);
		await expect(unlockPdf(new TextEncoder().encode('not a pdf'), '')).rejects.toThrow(INVALID_MESSAGE);
	});

	it('undoes this site’s own protection, page for page', async () => {
		const original = await PDFDocument.create();
		const font = await original.embedFont(StandardFonts.Helvetica);
		for (const words of ['First page', 'Second page'])
			original.addPage([300, 200]).drawText(words, { x: 20, y: 100, font, size: 18 });
		const source = await original.save();
		const protectedBytes = await encryptPdf(await PDFDocument.load(source), {
			userPassword: 'open me',
			ownerPassword: 'owner secret',
			permissions: permissionValue(['print']),
			encryptMetadata: true,
		});
		const result = await unlockPdf(protectedBytes, 'open me');
		expect(result.pageCount).toBe(2);
		expect((await viewPages(result.bytes)).map((page) => page.text)).toEqual(
			(await viewPages(source)).map((page) => page.text),
		);
		expect(describeUnlock(result.info, result.access, false)).toBe(
			'Unlocked with the password to open. The password and the restrictions (high-quality printing, copying text and images, editing, comments, filling forms, page assembly and accessibility) are removed: the copy opens anywhere without a password.',
		);
	});
});

describe('descriptions', () => {
	it('lists what the protection does', async () => {
		const pdf = await encrypted(fixture('r6-aes-256.pdf'));
		expect(describeEncryption(pdf.info, false)).toEqual([
			['Encryption', 'AES-256 (revision 6)'],
			['Password to open', 'Required'],
			['Restricted', 'High-quality printing, copying text and images, editing, comments and page assembly'],
		]);
		const attachments = await encrypted(fixture('r4-attachments-only.pdf'));
		expect(describeEncryption(attachments.info, false)).toEqual([
			['Encryption', 'AES-128 (revision 4)'],
			['Password to open', 'Only for the attached files'],
			[
				'Restricted',
				'High-quality printing, copying text and images, editing, comments, filling forms, page assembly and accessibility',
			],
			['Encrypted', 'Only the attached files'],
		]);
		const metadata = await encrypted(fixture('r4-aes-128-plain-metadata.pdf'));
		expect(describeEncryption(metadata.info, false)).toContainEqual([
			'Metadata',
			'Left readable (not encrypted)',
		]);
	});

	it('says how it was unlocked', async () => {
		const info = (await encrypted(fixture('r6-aes-256.pdf'))).info;
		expect(describeUnlock(info, 'owner', false)).toMatch(
			/^Unlocked with the owner \(permissions\) password\. The password and the restrictions \(high-quality printing, .*page assembly\) are removed/,
		);
		const open = { ...info, permissions: new Set(ALL_PERMISSIONS) };
		expect(restrictionsText(open)).toBe('None');
		expect(describeUnlock(open, 'user', false)).toBe(
			'Unlocked with the password to open. The password is removed: the copy opens anywhere without one.',
		);
		expect(describeUnlock(open, 'owner', true)).toBe(
			'This PDF had encryption but no password and no restrictions. The encryption is removed.',
		);
		expect(permissionList(['print', 'copy'])).toBe('printing and copying text and images');
	});
});
