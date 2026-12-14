import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { allowedPermissions, permissionValue } from '~/lib/pdf-crypt';
import { loadAnyPdf } from '~/lib/pdf-security';
import {
	ALL_PERMISSIONS,
	ALREADY_PROTECTED,
	checkSettings,
	DEFAULT_ALLOWED,
	describeProtection,
	effectivePermissions,
	passwordStrength,
	protectOptions,
	protectPdf,
	type ProtectSettings,
} from './logic';

const SETTINGS: ProtectSettings = {
	open: true,
	userPassword: 'Tangerine-Kettle-48',
	userConfirm: 'Tangerine-Kettle-48',
	restrict: false,
	ownerPassword: '',
	ownerConfirm: '',
	allowed: DEFAULT_ALLOWED,
	plainMetadata: false,
};
const settings = (changes: Partial<ProtectSettings> = {}): ProtectSettings => ({ ...SETTINGS, ...changes });
const restricted = settings({ restrict: true, ownerPassword: 'owner key 2', ownerConfirm: 'owner key 2' });

describe('settings', () => {
	it('explains what is missing or wrong', () => {
		expect(checkSettings(SETTINGS)).toBeUndefined();
		expect(checkSettings(restricted)).toBeUndefined();
		expect(checkSettings(settings({ open: false }))).toMatch(/Choose a password/);
		expect(checkSettings(settings({ userPassword: '', userConfirm: '' }))).toMatch(
			/Enter a password to open/,
		);
		expect(checkSettings(settings({ userConfirm: 'Tangerine-Kettle-49' }))).toMatch(
			/passwords to open don't match/,
		);
		expect(checkSettings({ ...restricted, ownerPassword: '' })).toMatch(/Enter a permissions password/);
		expect(checkSettings({ ...restricted, ownerConfirm: 'other' })).toMatch(
			/permissions passwords don't match/,
		);
		expect(
			checkSettings({
				...restricted,
				ownerPassword: SETTINGS.userPassword,
				ownerConfirm: SETTINGS.userPassword,
			}),
		).toMatch(/different permissions password/);
		// Without a password to open, the permissions password stands alone.
		expect(checkSettings({ ...restricted, open: false, userPassword: '', userConfirm: '' })).toBeUndefined();
	});

	it('turns the choices into passwords and /P', () => {
		expect(protectOptions(SETTINGS)).toEqual({
			userPassword: SETTINGS.userPassword,
			ownerPassword: SETTINGS.userPassword,
			permissions: permissionValue(ALL_PERMISSIONS),
			encryptMetadata: true,
		});
		const both = protectOptions({ ...restricted, allowed: ['print', 'copy'], plainMetadata: true });
		expect(both).toMatchObject({
			userPassword: SETTINGS.userPassword,
			ownerPassword: 'owner key 2',
			encryptMetadata: false,
		});
		expect([...allowedPermissions(both.permissions, 6)].sort()).toEqual(['copy', 'print']);
		const ownerOnly = protectOptions({ ...restricted, open: false });
		expect(ownerOnly.userPassword).toBe('');
		expect(ownerOnly.ownerPassword).toBe('owner key 2');
	});

	it('adds permissions that others include, and drops high-quality printing without printing', () => {
		expect(effectivePermissions(['annotate'])).toEqual(['annotate', 'fillForms']);
		expect(effectivePermissions(['modify'])).toEqual(['modify', 'assemble']);
		expect(effectivePermissions(['printHighQuality'])).toEqual([]);
		expect(effectivePermissions(['print', 'printHighQuality'])).toEqual(['print', 'printHighQuality']);
	});

	it('describes the protection in plain words', () => {
		expect(describeProtection(SETTINGS)).toBe(
			'Needs the password to open. Anyone who has it can do anything with the PDF.',
		);
		expect(describeProtection(restricted)).toBe(
			'Needs the password to open. Without the permissions password, apps that respect permissions allow only printing, high-quality printing and accessibility.',
		);
		expect(describeProtection({ ...restricted, open: false, allowed: [] })).toBe(
			'Anyone can open it. Without the permissions password, apps that respect permissions allow nothing beyond reading.',
		);
		expect(describeProtection({ ...restricted, allowed: ALL_PERMISSIONS })).toMatch(/Nothing is restricted/);
	});
});

describe('passwordStrength', () => {
	it('calls common passwords very weak, however they are dressed up', () => {
		for (const password of [
			'password',
			'Password1',
			'P@ssw0rd!',
			'qwerty123',
			'letmein',
			'123456789',
			'iloveyou!!',
		])
			expect(passwordStrength(password)).toMatchObject({ score: 0, label: 'Very weak' });
		expect(passwordStrength('P@ssw0rd!').advice).toMatch(/most common/);
	});

	it('gives little credit for repeats, sequences and common words', () => {
		expect(passwordStrength('aaaaaaaaaaaaaaaa').score).toBe(0);
		expect(passwordStrength('abcdefgh12345678').score).toBeLessThanOrEqual(1);
		expect(passwordStrength('monkeydragonsunshine').score).toBeLessThanOrEqual(2);
		expect(passwordStrength('abcdefgh12345678').advice).toMatch(/runs/);
		expect(passwordStrength('monkeydragonsunshine').advice).toMatch(/common words/);
		// A run of letters counts about as much as one dictionary word.
		expect(passwordStrength('mydogspot').label).toBe('Very weak');
		expect(passwordStrength('Summer2024!').label).toBe('Very weak');
	});

	it('rates length and variety', () => {
		expect(passwordStrength('').score).toBe(0);
		expect(passwordStrength('k3#R').score).toBe(0);
		expect(passwordStrength('k3#Rq9!z')).toMatchObject({
			label: 'Fair',
			advice: expect.stringMatching(/longer/),
		});
		expect(passwordStrength('k3#Rq9!zP2@w').score).toBeGreaterThanOrEqual(3);
		expect(passwordStrength('vX7#qL2!mR9$wT4&').label).toBe('Very strong');
		expect(passwordStrength('tangerine kettle orbit maple').label).toBe('Strong');
		expect(passwordStrength('open sesame').label).toBe('Weak');
		expect(passwordStrength('k3#R').advice).toMatch(/longer/);
		expect(passwordStrength('vX7#qL2!mR9$wT4&').advice).toMatch(/Keep it somewhere safe/);
	});

	it('never rates a longer random password lower than its prefix', () => {
		const password = 'fP9#kL2@vQ8!tZ5^';
		let previous = 0;
		for (let n = 1; n <= password.length; n++) {
			const { bits } = passwordStrength(password.slice(0, n));
			expect(bits).toBeGreaterThanOrEqual(previous);
			previous = bits;
		}
	});
});

type PdfJs = typeof import('pdfjs-dist');

async function readWithPdfJs(bytes: Uint8Array, password?: string) {
	const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs;
	const task = lib.getDocument({ data: bytes.slice(), password, verbosity: 0, useSystemFonts: false });
	try {
		const doc = await task.promise;
		const content = await (await doc.getPage(1)).getTextContent();
		const permissions = await doc.getPermissions();
		return {
			text: content.items.map((item) => ('str' in item ? item.str : '')).join(''),
			permissions: permissions ? [...permissions].sort((a, b) => a - b) : null,
		};
	} catch (err) {
		return { error: (err as { code?: number }).code };
	} finally {
		await task.destroy();
	}
}

async function sample(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage([300, 200]).drawText('Board minutes', { font: await doc.embedFont(StandardFonts.Helvetica) });
	return doc.save();
}

describe('protectPdf', () => {
	it('needs the password to open, then allows everything', async () => {
		const bytes = await protectPdf(await sample(), SETTINGS);
		expect(await readWithPdfJs(bytes)).toEqual({ error: 1 });
		const read = await readWithPdfJs(bytes, SETTINGS.userPassword);
		expect(read.text).toBe('Board minutes');
		// Every permission flag PDF.js knows is set.
		expect(read.permissions).toEqual([0x04, 0x08, 0x10, 0x20, 0x100, 0x200, 0x400, 0x800]);
	});

	it('restricts without a password to open', async () => {
		const bytes = await protectPdf(await sample(), { ...restricted, open: false, allowed: ['print'] });
		const read = await readWithPdfJs(bytes);
		expect(read.text).toBe('Board minutes');
		expect(read.permissions).toEqual([0x04]);
		const loaded = await loadAnyPdf(bytes);
		expect(loaded.encrypted && (await loaded.pdf.check('owner key 2'))).toBe('owner');
	});

	it('refuses bad settings and PDFs that already have a password', async () => {
		await expect(protectPdf(await sample(), settings({ userConfirm: 'x' }))).rejects.toThrow(/don't match/);
		const once = await protectPdf(await sample(), SETTINGS);
		await expect(protectPdf(once, SETTINGS)).rejects.toThrow(ALREADY_PROTECTED);
		await expect(protectPdf(new Uint8Array([1, 2, 3]), SETTINGS)).rejects.toThrow(/valid PDF/);
	});
});
