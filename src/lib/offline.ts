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

/** Tries per file: GitHub Pages answers a burst of requests with the odd 503. */
export const MAX_ATTEMPTS = 6;

/** Statuses worth trying again: rate limits and server errors, not a missing file. */
export function isTransient(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

/**
 * How long to wait before attempt `attempt + 1` (counted from 1): the server's Retry-After if it
 * sent one (seconds, capped at a minute), otherwise 1, 2, 4, 8… seconds.
 */
export function retryDelay(attempt: number, retryAfter?: string | null): number {
	const seconds = Number(retryAfter);
	if (retryAfter && Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
	return Math.min(2 ** (attempt - 1), 30) * 1000;
}

/** Raised for a file that failed for good, so the download can go on with the others. */
export class DownloadError extends Error {
	constructor(
		readonly path: string,
		readonly status: number,
	) {
		super(`Couldn't download ${path} (${status ? `HTTP ${status}` : 'network error'}).`);
	}
}
