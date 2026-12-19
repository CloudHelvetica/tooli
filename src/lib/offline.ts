import { assetKey, type Pack, type PackFile } from './offline-packs';

/** Packs bigger than this start unticked, so a phone doesn't fill up with things it may never use. */
export const AUTO_SELECT_LIMIT = 200 * 1024 * 1024;

export interface PackStatus {
	savedBytes: number;
	missing: PackFile[];
}

/** How much of a pack is already cached, given the URLs (absolute) of every cached request. */
export function packStatus(pack: Pack, cached: Set<string>, origin: string, base: string): PackStatus {
	let savedBytes = 0;
	const missing: PackFile[] = [];
	for (const file of pack.files) {
		const [path, size, hash] = file;
		if (cached.has(new URL(assetKey(base, path, hash), origin).href)) savedBytes += size;
		else missing.push(file);
	}
	return { savedBytes, missing };
}

/** Ticked to start with: anything already partly saved, and everything that isn't huge. */
export function startsSelected(pack: Pack, status: PackStatus): boolean {
	return status.savedBytes > 0 || pack.bytes <= AUTO_SELECT_LIMIT;
}

/** Whole megabytes, for sizes in a list ("12 MB", "less than 1 MB"). */
export function megabytes(bytes: number): string {
	const mb = bytes / 1024 / 1024;
	if (mb < 1) return 'less than 1 MB';
	return `${Math.round(mb).toLocaleString('en')} MB`;
}
