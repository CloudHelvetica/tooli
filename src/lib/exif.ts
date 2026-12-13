/**
 * Minimal EXIF (TIFF) reader and writer. Pure functions, no DOM.
 *
 * EXIF data is a little TIFF file: a header, then "IFDs" (lists of tagged
 * values). IFD0 describes the image and points to the Exif and GPS IFDs;
 * IFD1, if present, describes an embedded thumbnail.
 */

export type IfdName = 'image' | 'exif' | 'gps' | 'interop' | 'thumbnail';
export type ExifValue = string | number | number[] | Uint8Array;

export interface ExifTag {
	ifd: IfdName;
	tag: number;
	type: number;
	value: ExifValue;
}

export interface ExifData {
	tags: ExifTag[];
	/** The embedded thumbnail JPEG, if IFD1 has one. */
	thumbnail?: Uint8Array;
}

/** Bytes per value, by TIFF type id. */
const TYPE_SIZE: Record<number, number> = {
	1: 1,
	2: 1,
	3: 2,
	4: 4,
	5: 8,
	6: 1,
	7: 1,
	8: 2,
	9: 4,
	10: 8,
	11: 4,
	12: 8,
};
const MAX_VALUES = 256;
const MAX_ENTRIES = 1000;

export const TAG = {
	Orientation: 0x0112,
	ExifIfd: 0x8769,
	GpsIfd: 0x8825,
	InteropIfd: 0xa005,
	ThumbnailOffset: 0x0201,
	ThumbnailLength: 0x0202,
} as const;

/** Parse TIFF-structured EXIF bytes (starting at "II*\0" or "MM\0*"). Throws on a bad header. */
export function parseTiff(data: Uint8Array): ExifData {
	if (data.length < 8) throw new Error('EXIF data is too short.');
	const little = data[0] === 0x49 && data[1] === 0x49;
	if (!little && !(data[0] === 0x4d && data[1] === 0x4d)) throw new Error('EXIF data has no TIFF header.');
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const inBounds = (offset: number, size: number) => offset >= 0 && offset + size <= data.length;
	const u16 = (o: number) => view.getUint16(o, little);
	const u32 = (o: number) => view.getUint32(o, little);
	if (u16(2) !== 42) throw new Error('EXIF data has an invalid TIFF header.');

	const tags: ExifTag[] = [];
	const visited = new Set<number>();
	const decoder = new TextDecoder('utf-8');

	function readValue(type: number, count: number, at: number): ExifValue {
		if (type === 2) {
			const raw = data.subarray(at, at + count);
			const nul = raw.indexOf(0);
			return decoder.decode(nul === -1 ? raw : raw.subarray(0, nul)).trim();
		}
		if (type === 7) return data.subarray(at, at + count);
		const n = Math.min(count, MAX_VALUES);
		const values: number[] = [];
		for (let i = 0; i < n; i++) {
			const o = at + i * TYPE_SIZE[type]!;
			switch (type) {
				case 1:
					values.push(data[o]!);
					break;
				case 6:
					values.push(view.getInt8(o));
					break;
				case 3:
					values.push(u16(o));
					break;
				case 8:
					values.push(view.getInt16(o, little));
					break;
				case 4:
					values.push(u32(o));
					break;
				case 9:
					values.push(view.getInt32(o, little));
					break;
				case 5: {
					const den = u32(o + 4);
					values.push(den === 0 ? 0 : u32(o) / den);
					break;
				}
				case 10: {
					const den = view.getInt32(o + 4, little);
					values.push(den === 0 ? 0 : view.getInt32(o, little) / den);
					break;
				}
				case 11:
					values.push(view.getFloat32(o, little));
					break;
				case 12:
					values.push(view.getFloat64(o, little));
					break;
			}
		}
		return values.length === 1 ? values[0]! : values;
	}

	/** Read one IFD; returns the offset of the next IFD (0 if none). */
	function readIfd(offset: number, ifd: IfdName): number {
		if (!offset || visited.has(offset) || !inBounds(offset, 2)) return 0;
		visited.add(offset);
		const count = Math.min(u16(offset), MAX_ENTRIES);
		const subIfds: [number, IfdName][] = [];
		for (let i = 0; i < count; i++) {
			const entry = offset + 2 + i * 12;
			if (!inBounds(entry, 12)) break;
			const tag = u16(entry);
			const type = u16(entry + 2);
			const n = u32(entry + 4);
			const size = TYPE_SIZE[type];
			if (!size) continue;
			const byteSize = size * n;
			const at = byteSize <= 4 ? entry + 8 : u32(entry + 8);
			if (!inBounds(at, byteSize)) continue;
			const value = readValue(type, n, at);
			tags.push({ ifd, tag, type, value });
			if (typeof value === 'number') {
				if (ifd === 'image' && tag === TAG.ExifIfd) subIfds.push([value, 'exif']);
				if (ifd === 'image' && tag === TAG.GpsIfd) subIfds.push([value, 'gps']);
				if (ifd === 'exif' && tag === TAG.InteropIfd) subIfds.push([value, 'interop']);
			}
		}
		const nextAt = offset + 2 + count * 12;
		const next = inBounds(nextAt, 4) ? u32(nextAt) : 0;
		for (const [sub, name] of subIfds) readIfd(sub, name);
		return next;
	}

	const ifd1 = readIfd(u32(4), 'image');
	if (ifd1) readIfd(ifd1, 'thumbnail');

	let thumbnail: Uint8Array | undefined;
	const thumbOffset = tags.find((t) => t.ifd === 'thumbnail' && t.tag === TAG.ThumbnailOffset)?.value;
	const thumbLength = tags.find((t) => t.ifd === 'thumbnail' && t.tag === TAG.ThumbnailLength)?.value;
	if (
		typeof thumbOffset === 'number' &&
		typeof thumbLength === 'number' &&
		inBounds(thumbOffset, thumbLength)
	) {
		thumbnail = data.subarray(thumbOffset, thumbOffset + thumbLength);
	}
	return { tags, thumbnail };
}

/** Find a tag's value in parsed EXIF. */
export function getTag(exif: ExifData, ifd: IfdName, tag: number): ExifValue | undefined {
	return exif.tags.find((t) => t.ifd === ifd && t.tag === tag)?.value;
}

/** EXIF orientation (1–8), or 1 when absent or invalid. */
export function orientationOf(exif: ExifData): number {
	const value = getTag(exif, 'image', TAG.Orientation);
	return typeof value === 'number' && value >= 1 && value <= 8 ? value : 1;
}

/** The smallest valid EXIF block: a big-endian TIFF holding only an Orientation tag. */
export function orientationOnlyTiff(orientation: number): Uint8Array {
	const out = new Uint8Array(26);
	const view = new DataView(out.buffer);
	out.set([0x4d, 0x4d, 0x00, 0x2a]);
	view.setUint32(4, 8); // IFD0 offset
	view.setUint16(8, 1); // one entry
	view.setUint16(10, TAG.Orientation);
	view.setUint16(12, 3); // SHORT
	view.setUint32(14, 1); // count
	view.setUint16(18, orientation);
	view.setUint32(22, 0); // no next IFD
	return out;
}

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

/** Whether `bytes` starts with `prefix` (at `offset`). */
export function startsWith(bytes: Uint8Array, prefix: ArrayLike<number> | string, offset = 0): boolean {
	const p = typeof prefix === 'string' ? [...prefix].map((c) => c.charCodeAt(0)) : prefix;
	if (bytes.length < offset + p.length) return false;
	for (let i = 0; i < p.length; i++) if (bytes[offset + i] !== p[i]) return false;
	return true;
}

/** Strip an optional "Exif\0\0" prefix (used by JPEG APP1 and some WebP/PNG writers). */
export function unwrapExif(payload: Uint8Array): Uint8Array {
	return startsWith(payload, EXIF_HEADER) ? payload.subarray(6) : payload;
}

/** Wrap TIFF bytes as a JPEG APP1 segment (marker included). */
export function exifApp1Segment(tiff: Uint8Array): Uint8Array {
	const length = 2 + EXIF_HEADER.length + tiff.length;
	if (length > 0xffff) throw new Error('EXIF block is too large for a JPEG segment.');
	const out = new Uint8Array(2 + length);
	out.set([0xff, 0xe1, length >> 8, length & 0xff, ...EXIF_HEADER]);
	out.set(tiff, 10);
	return out;
}

/**
 * Read the EXIF orientation of a JPEG without decoding it (1 when there is none).
 * Only the header segments before the image data are examined.
 */
export function jpegOrientation(bytes: Uint8Array): number {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
	let pos = 2;
	while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
		const marker = bytes[pos + 1]!;
		if (marker === 0xff) {
			pos++;
			continue;
		}
		if (marker === 0xda || marker === 0xd9) break;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			pos += 2;
			continue;
		}
		const length = (bytes[pos + 2]! << 8) | bytes[pos + 3]!;
		const payload = bytes.subarray(pos + 4, pos + 2 + length);
		if (marker === 0xe1 && startsWith(payload, EXIF_HEADER)) {
			try {
				return orientationOf(parseTiff(payload.subarray(6)));
			} catch {
				return 1;
			}
		}
		pos += 2 + length;
	}
	return 1;
}

/**
 * Read the EXIF orientation of a PNG from its eXIf chunk (1 when there is none).
 * Browsers apply it when showing the image, so anything that redraws a PNG should too.
 */
export function pngOrientation(bytes: Uint8Array): number {
	if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 1;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let pos = 8;
	while (pos + 12 <= bytes.length) {
		const length = view.getUint32(pos);
		// eXIf must come before the image data.
		if (startsWith(bytes, 'IDAT', pos + 4) || startsWith(bytes, 'IEND', pos + 4)) break;
		if (startsWith(bytes, 'eXIf', pos + 4)) {
			try {
				return orientationOf(parseTiff(unwrapExif(bytes.subarray(pos + 8, pos + 8 + length))));
			} catch {
				return 1;
			}
		}
		pos += 12 + length;
	}
	return 1;
}
