/** Pure helpers for the HEIC converter: output names and what the original file held. */
import { withExtension, withSuffix } from '~/lib/file-utils';
import type { HeifInfo, PhotoDetails } from '~/lib/heif';
import { FORMATS, type OutputFormat } from '~/lib/image-encode';

/** One name per image: "IMG_1.jpg", or "IMG_1-1.jpg", "IMG_1-2.jpg"… when a file holds several. */
export function outputNames(name: string, count: number, format: OutputFormat): string[] {
	const ext = FORMATS[format].ext;
	if (count <= 1) return [withExtension(name, ext)];
	return Array.from({ length: count }, (_, i) => withExtension(withSuffix(name, `-${i + 1}`), ext));
}

/** EXIF date "2026:07:14 10:22:33" → "2026-07-14 10:22". */
export function formatExifDate(value: string): string {
	const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})/.exec(value);
	return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}` : value;
}

/** Human names for auxiliary images (alpha is merged into the output, so it isn't listed). */
export function auxiliaryNames(types: string[]): string[] {
	const names = new Set<string>();
	for (const type of types) {
		if (/alpha/i.test(type) || type.endsWith(':auxid:1')) continue;
		if (/depth|disparity/i.test(type) || type.endsWith(':auxid:2')) names.add('depth map');
		else if (/hdrgainmap|gainmap/i.test(type)) names.add('HDR gain map');
		else if (/matte/i.test(type)) names.add('portrait matte');
		else names.add('auxiliary image');
	}
	return [...names];
}

/**
 * What the converted file leaves behind, in plain words. `location` is flagged so the UI
 * can highlight it.
 */
export function removedSummary(
	info: Pick<HeifInfo, 'auxiliary' | 'thumbnails' | 'xmp' | 'exif'>,
	details: PhotoDetails,
): { location?: string; other: string[] } {
	const other: string[] = [];
	if (details.camera) other.push(`camera (${details.camera})`);
	if (details.date) other.push(`date taken (${formatExifDate(details.date)})`);
	if (info.exif && !details.camera && !details.date && !details.location) other.push('EXIF data');
	if (info.xmp) other.push('XMP metadata');
	if (info.thumbnails) other.push(info.thumbnails === 1 ? 'a thumbnail' : `${info.thumbnails} thumbnails`);
	other.push(...auxiliaryNames(info.auxiliary).map((name) => `the ${name}`));
	const location = details.location
		? `${details.location.latitude.toFixed(5)}, ${details.location.longitude.toFixed(5)}`
		: undefined;
	return { location, other };
}

/** "a, b and c" */
export function listJoin(items: string[]): string {
	if (items.length <= 1) return items.join('');
	return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
