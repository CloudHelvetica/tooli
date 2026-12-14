/**
 * Unlock a PDF: decrypt it with its password — or with none when it only has restrictions —
 * and save it without encryption. Pure; the decryption itself is ~/lib/pdf-security.
 */
import { PERMISSIONS, type Permission } from '~/lib/pdf-crypt';
import {
	isSigned,
	loadAnyPdf,
	restrictions,
	saveDecrypted,
	type Access,
	type EncryptedPdf,
	type EncryptionInfo,
} from '~/lib/pdf-security';

export const NOT_ENCRYPTED = "This PDF isn't password-protected or restricted: there's nothing to unlock.";

const list = (items: string[]) => new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(items);

/** "printing, copying text and images and editing". */
export function permissionList(permissions: Permission[]): string {
	return list(permissions.map((permission) => PERMISSIONS[permission].label.toLowerCase()));
}

/** What anyone who opens the PDF can't do without the owner password, as a sentence-case phrase. */
export function restrictionsText(info: EncryptionInfo): string {
	const blocked = restrictions(info);
	if (!blocked.length) return 'None';
	const text = permissionList(blocked);
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Rows describing the protection, for a key–value list. */
export function describeEncryption(info: EncryptionInfo, opensWithoutPassword: boolean): [string, string][] {
	const rows: [string, string][] = [
		['Encryption', `${info.cipher} (revision ${info.revision})`],
		[
			'Password to open',
			opensWithoutPassword ? 'None' : info.attachmentsOnly ? 'Only for the attached files' : 'Required',
		],
		['Restricted', restrictionsText(info)],
	];
	if (info.attachmentsOnly) rows.push(['Encrypted', 'Only the attached files']);
	if (info.plainMetadata) rows.push(['Metadata', 'Left readable (not encrypted)']);
	return rows;
}

/** Whether the PDF opens without a password, i.e. it only has restrictions (or an empty password). */
export async function opensWithoutPassword(pdf: EncryptedPdf): Promise<boolean> {
	return (await pdf.check('')) !== null;
}

/** One or two sentences on what unlocking did. */
export function describeUnlock(info: EncryptionInfo, access: Access, withoutPassword: boolean): string {
	const blocked = restrictions(info);
	const lifted = blocked.length ? ` (${permissionList(blocked)})` : '';
	if (withoutPassword)
		return blocked.length
			? `This PDF had no password to open, only restrictions${lifted}. They're removed, so any app can print, copy and edit it.`
			: 'This PDF had encryption but no password and no restrictions. The encryption is removed.';
	const how = access === 'owner' ? 'the owner (permissions) password' : 'the password to open';
	return blocked.length
		? `Unlocked with ${how}. The password and the restrictions${lifted} are removed: the copy opens anywhere without a password.`
		: `Unlocked with ${how}. The password is removed: the copy opens anywhere without one.`;
}

export interface Unlocked {
	bytes: Uint8Array;
	access: Access;
	info: EncryptionInfo;
	/** No password was needed: the PDF only had restrictions. */
	withoutPassword: boolean;
	pageCount: number;
	/** The PDF was digitally signed: the signature doesn't survive unlocking. */
	signed: boolean;
}

/**
 * Decrypt `pdf` with `password` (try "" first for restriction-only PDFs) and save it unencrypted.
 * Throws WRONG_PASSWORD for a wrong password.
 */
export async function unlockLoaded(
	pdf: EncryptedPdf,
	password: string,
	onProgress?: (done: number, total: number) => void,
): Promise<Unlocked> {
	const withoutPassword = await opensWithoutPassword(pdf);
	const { doc, access } = await pdf.decrypt(withoutPassword ? '' : password, onProgress);
	return {
		bytes: await saveDecrypted(doc),
		access,
		info: pdf.info,
		withoutPassword,
		pageCount: doc.getPageCount(),
		signed: isSigned(doc.context),
	};
}

/** Load and unlock a PDF in one go. Throws NOT_ENCRYPTED for a PDF without encryption. */
export async function unlockPdf(
	bytes: Uint8Array,
	password: string,
	onProgress?: (done: number, total: number) => void,
): Promise<Unlocked> {
	const loaded = await loadAnyPdf(bytes);
	if (!loaded.encrypted) throw new Error(NOT_ENCRYPTED);
	return unlockLoaded(loaded.pdf, password, onProgress);
}
