/**
 * Remove metadata from JPEG, PNG, WebP, HEIC and AVIF files without re-encoding them:
 * the image data is copied byte for byte, so there is no quality loss.
 *
 * Each container is walked block by block. Blocks needed to show the image
 * correctly are kept; everything else (EXIF, XMP, IPTC, comments, text
 * chunks, vendor data, data after the end of the image…) is dropped and,
 * where it is readable, summarised so the user can see what was removed.
 */
import {
	exifApp1Segment,
	getTag,
	orientationOf,
	orientationOnlyTiff,
	parseTiff,
	startsWith,
	unwrapExif,
	type ExifData,
	type ExifValue,
} from '~/lib/exif';
import { blankHeifMetadata, isHeic } from '~/lib/heif';
import { formatBytes } from '~/lib/file-utils';
import { concatBytes, crc32 } from '~/lib/zip';

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'heic' | 'avif';

export interface StripOptions {
	/** Re-add a minimal EXIF block holding only the orientation, so photos aren't shown sideways. */
	keepOrientation: boolean;
	/** Keep the ICC colour profile, so colours don't shift. */
	keepColorProfile: boolean;
}

export interface Finding {
	label: string;
	value: string;
	/** Personal or identifying: location, serial numbers, names, hidden thumbnails. */
	sensitive?: boolean;
}

export interface StripResult {
	format: ImageFormat;
	bytes: Uint8Array;
	/** Blocks that were dropped, e.g. "EXIF · 12.3 KB". */
	removed: string[];
	/** Readable fields from the dropped metadata. */
	findings: Finding[];
	location?: { latitude: number; longitude: number };
	orientation: number;
	/** What was deliberately kept, e.g. "Orientation (rotated 90° clockwise)". */
	kept: string[];
}

/** Everything a container walker found while stripping. */
interface Collected {
	bytes: Uint8Array;
	removed: { label: string; size: number }[];
	exif?: Uint8Array;
	xmp: string[];
	iptc: Uint8Array[];
	texts: [key: string, value: string][];
	keptProfile: boolean;
}

export const MIME: Record<ImageFormat, string> = {
	jpeg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	heic: 'image/heic',
	avif: 'image/avif',
};

export function detectFormat(bytes: Uint8Array): ImageFormat | null {
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
	if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'webp';
	if (startsWith(bytes, 'ftyp', 4)) {
		if (isHeic(bytes)) return 'heic';
		if (startsWith(bytes, 'avif', 8) || startsWith(bytes, 'avis', 8) || startsWith(bytes, 'mif1', 8))
			return 'avif';
	}
	return null;
}

export function stripMetadata(bytes: Uint8Array, options: StripOptions): StripResult {
	const format = detectFormat(bytes);
	if (!format) {
		throw new Error(
			'Not a JPEG, PNG, WebP, HEIC or AVIF file. Other formats (GIF, TIFF…) can be cleaned by converting them with the Image Converter.',
		);
	}

	// First pass finds the orientation, so the walkers know whether to re-add it.
	const probe = walk(format, bytes, options, 1);
	let exif: ExifData | undefined;
	let exifError = false;
	if (probe.exif) {
		try {
			exif = parseTiff(probe.exif);
		} catch {
			exifError = true;
		}
	}
	const orientation = exif ? orientationOf(exif) : 1;
	// HEIC and AVIF store the rotation with the image itself, so theirs is never lost.
	const reAdd = options.keepOrientation && orientation !== 1 && format !== 'heic' && format !== 'avif';
	const result = reAdd ? walk(format, bytes, options, orientation) : probe;

	const findings: Finding[] = [];
	let location: StripResult['location'];
	if (exif) location = summariseExif(exif, findings);
	else if (exifError) findings.push({ label: 'EXIF', value: 'Present but unreadable (malformed)' });
	for (const xml of result.xmp) {
		const xmpLocation = summariseXmp(xml, findings);
		location ??= xmpLocation;
	}
	for (const block of result.iptc) summariseIptc(block, findings);
	for (const [key, value] of result.texts) findings.push({ label: key, value: truncate(value) });

	const kept: string[] = [];
	if (reAdd) kept.push(`Orientation (${ORIENTATION_NAMES[orientation]})`);
	if (result.keptProfile) kept.push('Colour profile');

	return {
		format,
		bytes: result.bytes,
		removed: groupRemoved(result.removed),
		findings,
		location,
		orientation,
		kept,
	};
}

/** "Text · 36 B", "Text · 36 B" → "Text ×2 · 72 B", keeping first-seen order. */
function groupRemoved(removed: Collected['removed']): string[] {
	const groups = new Map<string, { count: number; size: number }>();
	for (const { label, size } of removed) {
		const group = groups.get(label) ?? { count: 0, size: 0 };
		group.count++;
		group.size += size;
		groups.set(label, group);
	}
	return [...groups].map(
		([label, g]) => `${label}${g.count > 1 ? ` ×${g.count}` : ''} · ${formatBytes(g.size)}`,
	);
}

function walk(format: ImageFormat, bytes: Uint8Array, options: StripOptions, orientation: number): Collected {
	if (format === 'jpeg') return stripJpeg(bytes, options, orientation);
	if (format === 'png') return stripPng(bytes, options, orientation);
	if (format === 'heic' || format === 'avif') return stripHeif(bytes);
	return stripWebp(bytes, options, orientation);
}

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

/* ---------------------------------------------------------------- JPEG */

const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_EXT_ID = 'http://ns.adobe.com/xmp/extension/\0';

function stripJpeg(b: Uint8Array, options: StripOptions, orientation: number): Collected {
	const out: Uint8Array[] = [b.subarray(0, 2)];
	const found: Collected = { bytes: b, removed: [], xmp: [], iptc: [], texts: [], keptProfile: false };
	// Sizes include the 2-byte marker.
	const drop = (label: string, length: number) => found.removed.push({ label, size: length + 2 });
	// The orientation block goes after SOI and any JFIF header.
	let insertAt = 1;
	let multiPicture = false;
	let pos = 2;

	while (pos + 1 < b.length) {
		if (b[pos] !== 0xff) throw new Error(`This JPEG looks corrupt (no marker at byte ${pos}).`);
		const marker = b[pos + 1]!;
		if (marker === 0xff) {
			pos++; // fill byte
			continue;
		}
		if (marker === 0xd9) {
			out.push(b.subarray(pos, pos + 2));
			pos += 2;
			break;
		}
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			out.push(b.subarray(pos, pos + 2));
			pos += 2;
			continue;
		}
		if (pos + 4 > b.length) throw new Error('This JPEG is truncated.');
		const length = (b[pos + 2]! << 8) | b[pos + 3]!;
		const end = pos + 2 + length;
		if (length < 2 || end > b.length) throw new Error('This JPEG is truncated.');
		const segment = b.subarray(pos, end);
		const payload = b.subarray(pos + 4, end);
		pos = end;

		if (marker === 0xe0 && startsWith(payload, 'JFIF\0')) {
			out.push(segment);
			if (insertAt === out.length - 1) insertAt = out.length;
		} else if (marker === 0xe1 && startsWith(payload, 'Exif\0\0')) {
			found.exif ??= payload.subarray(6);
			drop('EXIF', length);
		} else if (marker === 0xe1 && startsWith(payload, XMP_ID)) {
			found.xmp.push(utf8.decode(payload.subarray(XMP_ID.length)));
			drop('XMP', length);
		} else if (marker === 0xe1 && startsWith(payload, XMP_EXT_ID)) {
			drop('Extended XMP', length);
		} else if (marker === 0xe2 && startsWith(payload, 'ICC_PROFILE\0')) {
			if (options.keepColorProfile) {
				out.push(segment);
				found.keptProfile = true;
			} else drop('Colour profile', length);
		} else if (marker === 0xe2 && startsWith(payload, 'MPF\0')) {
			multiPicture = true;
			drop('Multi-picture index', length);
		} else if (marker === 0xed && startsWith(payload, 'Photoshop 3.0\0')) {
			found.iptc.push(payload.subarray(14));
			drop('IPTC / Photoshop', length);
		} else if (marker === 0xee && startsWith(payload, 'Adobe')) {
			out.push(segment); // colour transform flag, needed to decode correctly
		} else if (marker >= 0xe0 && marker <= 0xef) {
			drop(appName(marker, payload), length);
		} else if (marker === 0xfe) {
			const text = latin1.decode(payload).replace(/\0+$/, '').trim();
			if (text) found.texts.push(['Comment', text]);
			drop('Comment', length);
		} else {
			out.push(segment);
			if (marker === 0xda) {
				// Entropy-coded scan data runs until the next real marker.
				let i = pos;
				while (i < b.length) {
					if (b[i] === 0xff) {
						const next = b[i + 1];
						if (next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) {
							i += 2;
							continue;
						}
						if (next === 0xff) {
							i++;
							continue;
						}
						break;
					}
					i++;
				}
				out.push(b.subarray(pos, i));
				pos = i;
			}
		}
	}

	if (pos < b.length) {
		drop(
			multiPicture ? 'Extra embedded images (e.g. HDR gain map, depth map)' : 'Data after the image',
			b.length - pos,
		);
	}
	if (orientation !== 1) out.splice(insertAt, 0, exifApp1Segment(orientationOnlyTiff(orientation)));
	found.bytes = concatBytes(out);
	return found;
}

function appName(marker: number, payload: Uint8Array): string {
	const id = ascii(payload.subarray(0, 16))
		.split('\0')[0]!
		.replace(/[^\x20-\x7e]/g, '');
	if (marker === 0xeb && (startsWith(payload, 'JP') || id.startsWith('JP')))
		return 'Content credentials / JUMBF';
	if (marker === 0xe0 && id === 'JFXX') return 'JFIF thumbnail';
	return id ? `APP${marker - 0xe0} “${id}”` : `APP${marker - 0xe0} segment`;
}

/* ---------------------------------------------------------------- PNG */

/** Ancillary chunks that affect how the image looks (or animates), so they're kept. */
const PNG_KEEP = new Set([
	'tRNS',
	'gAMA',
	'cHRM',
	'sRGB',
	'sBIT',
	'bKGD',
	'hIST',
	'pHYs',
	'sPLT',
	'cICP',
	'mDCv',
	'cLLi',
	'acTL',
	'fcTL',
	'fdAT',
]);

function stripPng(b: Uint8Array, options: StripOptions, orientation: number): Collected {
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const out: Uint8Array[] = [b.subarray(0, 8)];
	const found: Collected = { bytes: b, removed: [], xmp: [], iptc: [], texts: [], keptProfile: false };
	let pos = 8;
	let ended = false;

	while (pos + 12 <= b.length) {
		const length = view.getUint32(pos);
		const type = ascii(b.subarray(pos + 4, pos + 8));
		const end = pos + 12 + length;
		if (end > b.length) throw new Error('This PNG is truncated.');
		const chunk = b.subarray(pos, end);
		const data = b.subarray(pos + 8, pos + 8 + length);
		pos = end;
		const critical = type.charCodeAt(0) < 0x61; // uppercase first letter

		if (critical || PNG_KEEP.has(type)) {
			out.push(chunk);
			if (type === 'IHDR' && orientation !== 1) out.push(pngChunk('eXIf', orientationOnlyTiff(orientation)));
		} else if (type === 'iCCP' && options.keepColorProfile) {
			out.push(chunk);
			found.keptProfile = true;
		} else {
			if (type === 'eXIf') found.exif ??= unwrapExif(data);
			else if (type === 'tEXt') {
				const nul = data.indexOf(0);
				found.texts.push([latin1.decode(data.subarray(0, nul)), latin1.decode(data.subarray(nul + 1))]);
			} else if (type === 'iTXt') readITxt(data, found);
			else if (type === 'zTXt') {
				found.texts.push([latin1.decode(data.subarray(0, data.indexOf(0))), '(compressed text)']);
			} else if (type === 'tIME' && length === 7) {
				const t = new DataView(data.buffer, data.byteOffset, 7);
				const pad = (n: number) => String(n).padStart(2, '0');
				found.texts.push([
					'Last modified',
					`${t.getUint16(0)}-${pad(data[2]!)}-${pad(data[3]!)} ${pad(data[4]!)}:${pad(data[5]!)}:${pad(data[6]!)} UTC`,
				]);
			}
			found.removed.push({ label: PNG_LABELS[type] ?? `“${type}” chunk`, size: chunk.length });
		}
		if (type === 'IEND') {
			ended = true;
			break;
		}
	}
	if (!ended) throw new Error('This PNG is truncated (no IEND chunk).');
	if (pos < b.length) found.removed.push({ label: 'Data after the image', size: b.length - pos });
	found.bytes = concatBytes(out);
	return found;
}

const PNG_LABELS: Record<string, string> = {
	eXIf: 'EXIF',
	tEXt: 'Text',
	iTXt: 'Text',
	zTXt: 'Compressed text',
	tIME: 'Timestamp',
	iCCP: 'Colour profile',
	caBX: 'Content credentials',
};

function readITxt(data: Uint8Array, found: Collected): void {
	const keyEnd = data.indexOf(0);
	const key = latin1.decode(data.subarray(0, keyEnd));
	const compressed = data[keyEnd + 1] === 1;
	const langEnd = data.indexOf(0, keyEnd + 3);
	const transEnd = data.indexOf(0, langEnd + 1);
	if (keyEnd < 0 || langEnd < 0 || transEnd < 0) return;
	if (compressed) {
		found.texts.push([key, '(compressed text)']);
		return;
	}
	const text = utf8.decode(data.subarray(transEnd + 1));
	if (key === 'XML:com.adobe.xmp') found.xmp.push(text);
	else found.texts.push([key, text]);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

/* ---------------------------------------------------------------- WebP */

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);
const VP8X_ICC = 0x20;
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(b: Uint8Array, options: StripOptions, orientation: number): Collected {
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const found: Collected = { bytes: b, removed: [], xmp: [], iptc: [], texts: [], keptProfile: false };
	const riffEnd = Math.min(b.length, 8 + view.getUint32(4, true));
	const chunks: Uint8Array[] = [];
	let vp8x: Uint8Array | undefined;
	let pos = 12;

	while (pos + 8 <= riffEnd) {
		const fourcc = ascii(b.subarray(pos, pos + 4));
		const size = view.getUint32(pos + 4, true);
		const end = pos + 8 + size + (size % 2);
		if (pos + 8 + size > riffEnd) throw new Error('This WebP is truncated.');
		const chunk = b.subarray(pos, Math.min(end, riffEnd));
		const data = b.subarray(pos + 8, pos + 8 + size);
		pos = end;

		if (fourcc === 'VP8X') {
			vp8x = chunk.slice(); // copied: its flags are rewritten below
			chunks.push(vp8x);
		} else if (WEBP_KEEP.has(fourcc)) chunks.push(chunk);
		else if (fourcc === 'ICCP' && options.keepColorProfile) {
			chunks.push(chunk);
			found.keptProfile = true;
		} else {
			if (fourcc === 'EXIF') found.exif ??= unwrapExif(data);
			if (fourcc === 'XMP ') found.xmp.push(utf8.decode(data));
			const label =
				{ EXIF: 'EXIF', 'XMP ': 'XMP', ICCP: 'Colour profile' }[fourcc] ?? `“${fourcc.trim()}” chunk`;
			found.removed.push({ label, size: chunk.length });
		}
	}
	if (riffEnd < b.length) found.removed.push({ label: 'Data after the image', size: b.length - riffEnd });

	if (vp8x) {
		let flags = vp8x[8]! & ~(VP8X_EXIF | VP8X_XMP);
		if (!found.keptProfile) flags &= ~VP8X_ICC;
		if (orientation !== 1) {
			// EXIF goes after the image data.
			const tiff = orientationOnlyTiff(orientation);
			const chunk = new Uint8Array(8 + tiff.length);
			chunk.set([0x45, 0x58, 0x49, 0x46]); // "EXIF"
			new DataView(chunk.buffer).setUint32(4, tiff.length, true);
			chunk.set(tiff, 8);
			chunks.push(chunk);
			flags |= VP8X_EXIF;
		}
		vp8x[8] = flags;
	}

	const body = concatBytes(chunks);
	const head = new Uint8Array(12);
	head.set(b.subarray(0, 4));
	new DataView(head.buffer).setUint32(4, body.length + 4, true);
	head.set(b.subarray(8, 12), 8);
	found.bytes = concatBytes([head, body]);
	return found;
}

/* ---------------------------------------------------------------- HEIC and AVIF */

function stripHeif(b: Uint8Array): Collected {
	const { bytes, info, removed } = blankHeifMetadata(b);
	// A file cleaned before still has its (empty) blocks: don't report those as metadata again.
	const cleaned = bytes.length === b.length && bytes.every((byte, i) => byte === b[i]);
	return {
		bytes,
		removed: cleaned ? [] : removed,
		exif: cleaned ? undefined : info.exif,
		xmp: cleaned
			? []
			: info.metadata
					.filter((item) => item.kind === 'xmp')
					.map((item) =>
						utf8.decode(concatBytes(item.ranges.map(({ start, end }) => b.subarray(start, end)))),
					),
		iptc: [],
		texts: [],
		keptProfile: info.profile,
	};
}

/* ---------------------------------------------------------------- Summaries */

export const ORIENTATION_NAMES: Record<number, string> = {
	1: 'normal',
	2: 'mirrored',
	3: 'rotated 180°',
	4: 'mirrored vertically',
	5: 'mirrored and rotated 90° anticlockwise',
	6: 'rotated 90° clockwise',
	7: 'mirrored and rotated 90° clockwise',
	8: 'rotated 90° anticlockwise',
};

const str = (v: ExifValue | undefined): string => {
	if (v === undefined) return '';
	if (typeof v === 'string') return v;
	if (typeof v === 'number') return String(v);
	if (v instanceof Uint8Array) return '';
	return v.join(', ');
};

const num = (v: ExifValue | undefined): number | undefined =>
	typeof v === 'number' ? v : Array.isArray(v) && typeof v[0] === 'number' ? v[0] : undefined;

/** "2024:05:17 13:45:30" → "2024-05-17 13:45:30". */
const exifDate = (v: string) => v.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');

const truncate = (s: string, max = 300) => {
	const clean = s.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/** Decode UserComment (8-byte charset prefix) and Windows XP* tags (UTF-16LE bytes). */
function exifText(v: ExifValue | undefined, kind: 'user-comment' | 'utf16'): string {
	if (v === undefined) return '';
	const bytes = v instanceof Uint8Array ? v : Array.isArray(v) ? Uint8Array.from(v) : undefined;
	if (!bytes) return str(v);
	if (kind === 'utf16') return new TextDecoder('utf-16le').decode(bytes).replace(/\0+$/, '').trim();
	const charset = ascii(bytes.subarray(0, 8)).replace(/\0/g, '');
	const body = bytes.subarray(8);
	const text = charset === 'UNICODE' ? new TextDecoder('utf-16be').decode(body) : utf8.decode(body);
	return text.replace(/\0+$/, '').trim();
}

/** Degrees/minutes/seconds (+ N/S/E/W) → signed decimal degrees. */
function dms(value: ExifValue | undefined, ref: ExifValue | undefined): number | undefined {
	const parts = typeof value === 'number' ? [value] : Array.isArray(value) ? value : undefined;
	if (!parts?.length) return undefined;
	const [d = 0, m = 0, s = 0] = parts;
	const deg = d + m / 60 + s / 3600;
	return ref === 'S' || ref === 'W' ? -deg : deg;
}

function summariseExif(exif: ExifData, findings: Finding[]): StripResult['location'] {
	const add = (label: string, value: string, sensitive = false) => {
		if (value) findings.push({ label, value: truncate(value), sensitive });
	};
	const tag = (ifd: Parameters<typeof getTag>[1], id: number) => getTag(exif, ifd, id);

	let location: StripResult['location'];
	const lat = dms(tag('gps', 2), tag('gps', 1));
	const lon = dms(tag('gps', 4), tag('gps', 3));
	if (lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) {
		location = { latitude: lat, longitude: lon };
		add('GPS location', `${lat.toFixed(6)}, ${lon.toFixed(6)}`, true);
	} else if (exif.tags.some((t) => t.ifd === 'gps')) {
		add('GPS', 'GPS block present, but no position', false);
	}
	const altitude = num(tag('gps', 6));
	if (location && altitude !== undefined) {
		add('GPS altitude', `${(num(tag('gps', 5)) === 1 ? -altitude : altitude).toFixed(1)} m`, true);
	}
	const gpsDate = str(tag('gps', 0x1d));
	const gpsTime = tag('gps', 7);
	if (gpsDate && Array.isArray(gpsTime)) {
		const hms = gpsTime.map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
		add('GPS time', `${exifDate(gpsDate)} ${hms} UTC`, true);
	}

	const make = str(tag('image', 0x010f));
	const model = str(tag('image', 0x0110));
	add(
		'Camera',
		model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(' '),
	);
	const lensMake = str(tag('exif', 0xa433));
	const lensModel = str(tag('exif', 0xa434));
	add('Lens', lensModel.startsWith(lensMake) ? lensModel : [lensMake, lensModel].filter(Boolean).join(' '));

	const settings: string[] = [];
	const exposure = num(tag('exif', 0x829a));
	if (exposure) settings.push(exposure < 1 ? `1/${Math.round(1 / exposure)} s` : `${exposure} s`);
	const fNumber = num(tag('exif', 0x829d));
	if (fNumber) settings.push(`f/${Math.round(fNumber * 10) / 10}`);
	const iso = num(tag('exif', 0x8827));
	if (iso) settings.push(`ISO ${iso}`);
	const focal = num(tag('exif', 0x920a));
	if (focal) settings.push(`${Math.round(focal * 10) / 10} mm`);
	add('Settings', settings.join(' · '));

	const taken = str(tag('exif', 0x9003));
	const offset = str(tag('exif', 0x9011));
	add('Taken', taken && `${exifDate(taken)}${offset ? ` ${offset}` : ''}`);
	const modified = str(tag('image', 0x0132));
	if (modified !== taken) add('Modified', modified && exifDate(modified));

	add('Software', str(tag('image', 0x0131)));
	add('Computer', str(tag('image', 0x013c)), true);
	add('Artist', str(tag('image', 0x013b)), true);
	add('Author', exifText(tag('image', 0x9c9d), 'utf16'), true);
	add('Owner', str(tag('exif', 0xa430)), true);
	add('Copyright', str(tag('image', 0x8298)));
	add('Camera serial number', str(tag('exif', 0xa431)), true);
	add('Lens serial number', str(tag('exif', 0xa435)), true);
	add('Unique image ID', str(tag('exif', 0xa420)), true);
	add('Description', str(tag('image', 0x010e)));
	add('Title', exifText(tag('image', 0x9c9b), 'utf16'));
	add('Comment', exifText(tag('exif', 0x9286), 'user-comment'));
	add('Comment', exifText(tag('image', 0x9c9c), 'utf16'));
	add('Keywords', exifText(tag('image', 0x9c9e), 'utf16'));

	const orientation = orientationOf(exif);
	if (orientation !== 1) add('Orientation', ORIENTATION_NAMES[orientation]!);

	const makerNote = tag('exif', 0x927c);
	if (makerNote instanceof Uint8Array) {
		add(
			'Maker notes',
			`${formatBytes(makerNote.length)} of manufacturer data, which can include serial numbers`,
			true,
		);
	}
	if (exif.thumbnail) {
		add(
			'Embedded thumbnail',
			`${formatBytes(exif.thumbnail.length)} preview — may show the photo before it was cropped or edited`,
			true,
		);
	}
	return location;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => XML_ENTITIES[e]!);

/** Read a simple XMP property written either as an attribute or as an element (first rdf:li if a list). */
export function xmpProperty(xml: string, name: string): string {
	const escaped = name.replace(':', '\\:');
	const attr = new RegExp(`${escaped}="([^"]*)"`).exec(xml);
	if (attr) return unescapeXml(attr[1]!).trim();
	const element = new RegExp(
		`<${escaped}(?:\\s[^>]*)?>\\s*(?:<rdf:(?:Seq|Bag|Alt)>\\s*<rdf:li[^>]*>)?([^<]*)<`,
	).exec(xml);
	return element ? unescapeXml(element[1]!).trim() : '';
}

/** XMP GPS coordinates look like "37,46.494N" or "37,46,29.64N". */
export function xmpCoordinate(value: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?([NSEW])$/.exec(value.trim());
	if (!match) return undefined;
	const deg = Number(match[1]) + Number(match[2]) / 60 + Number(match[3] ?? 0) / 3600;
	return match[4] === 'S' || match[4] === 'W' ? -deg : deg;
}

function summariseXmp(xml: string, findings: Finding[]): StripResult['location'] {
	const add = (label: string, value: string, sensitive = false) => {
		if (value) findings.push({ label, value: truncate(value), sensitive });
	};
	let location: StripResult['location'];
	const lat = xmpCoordinate(xmpProperty(xml, 'exif:GPSLatitude'));
	const lon = xmpCoordinate(xmpProperty(xml, 'exif:GPSLongitude'));
	if (lat !== undefined && lon !== undefined) {
		location = { latitude: lat, longitude: lon };
		add('GPS location (XMP)', `${lat.toFixed(6)}, ${lon.toFixed(6)}`, true);
	}
	add('Creator', xmpProperty(xml, 'dc:creator'), true);
	add('Created with', xmpProperty(xml, 'xmp:CreatorTool'));
	const place = ['photoshop:City', 'photoshop:State', 'photoshop:Country'].map((p) => xmpProperty(xml, p));
	add('Place', place.filter(Boolean).join(', '), true);
	if (/<xmpMM:History\b/.test(xml)) add('Edit history', 'Records the editing steps and software used');
	return location;
}

const IPTC_FIELDS: Record<number, [label: string, sensitive: boolean]> = {
	5: ['Title', false],
	25: ['Keywords', false],
	80: ['By-line', true],
	90: ['City', true],
	95: ['State / province', true],
	101: ['Country', true],
	116: ['Copyright', false],
	120: ['Caption', false],
	122: ['Caption writer', true],
};

/** Photoshop image resources ("8BIM" blocks); resource 0x0404 holds IPTC-IIM records. */
function summariseIptc(irb: Uint8Array, findings: Finding[]): void {
	const view = new DataView(irb.buffer, irb.byteOffset, irb.byteLength);
	const values = new Map<number, string[]>();
	let pos = 0;
	while (pos + 12 <= irb.length && startsWith(irb, '8BIM', pos)) {
		const id = view.getUint16(pos + 4);
		const nameLength = irb[pos + 6]!;
		// Pascal-string name, padded to an even length.
		const at = pos + 6 + nameLength + 1 + ((nameLength + 1) % 2);
		if (at + 4 > irb.length) break;
		const size = view.getUint32(at);
		const data = irb.subarray(at + 4, at + 4 + size);
		pos = at + 4 + size + (size % 2);
		if (id !== 0x0404) continue;
		let i = 0;
		while (i + 5 <= data.length && data[i] === 0x1c) {
			const record = data[i + 1]!;
			const dataset = data[i + 2]!;
			const len = (data[i + 3]! << 8) | data[i + 4]!;
			if (len & 0x8000) break; // extended length, not used for text fields
			const text = utf8.decode(data.subarray(i + 5, i + 5 + len)).trim();
			if (record === 2 && IPTC_FIELDS[dataset] && text) {
				values.set(dataset, [...(values.get(dataset) ?? []), text]);
			}
			i += 5 + len;
		}
	}
	for (const [dataset, texts] of values) {
		const [label, sensitive] = IPTC_FIELDS[dataset]!;
		findings.push({ label, value: truncate(texts.join(', ')), sensitive });
	}
}
