/**
 * Byte-level builders for image test fixtures (TIFF/EXIF, JPEG, PNG, WebP).
 * Used only by unit tests: the images they make have valid containers but
 * their pixel data is not decodable.
 */
import { crc32, concatBytes } from '../zip';

export interface TiffEntry {
	tag: number;
	type: 'byte' | 'ascii' | 'short' | 'long' | 'rational' | 'undefined';
	/** ascii: a string; rational: flattened [num, den, num, den…]; undefined: bytes. */
	value: string | number[] | Uint8Array;
}

export interface TiffSpec {
	image: TiffEntry[];
	exif?: TiffEntry[];
	gps?: TiffEntry[];
	/** JPEG bytes for an IFD1 thumbnail. */
	thumbnail?: Uint8Array;
	littleEndian?: boolean;
}

const TYPE_ID = { byte: 1, ascii: 2, short: 3, long: 4, rational: 5, undefined: 7 } as const;

function entryBytes(entry: TiffEntry, little: boolean): { count: number; bytes: Uint8Array } {
	const { type, value } = entry;
	if (type === 'ascii') {
		const bytes = concatBytes([new TextEncoder().encode(value as string), new Uint8Array([0])]);
		return { count: bytes.length, bytes };
	}
	if (type === 'undefined') {
		const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
		return { count: bytes.length, bytes };
	}
	const numbers = value as number[];
	const size = type === 'byte' ? 1 : type === 'short' ? 2 : 4;
	const bytes = new Uint8Array(numbers.length * size);
	const view = new DataView(bytes.buffer);
	numbers.forEach((n, i) => {
		if (size === 1) bytes[i] = n;
		else if (size === 2) view.setUint16(i * 2, n, little);
		else view.setUint32(i * 4, n, little);
	});
	return { count: type === 'rational' ? numbers.length / 2 : numbers.length, bytes };
}

/** Build a TIFF/EXIF block with IFD0, optional Exif and GPS IFDs and an optional thumbnail. */
export function buildTiff(spec: TiffSpec): Uint8Array {
	const little = spec.littleEndian ?? false;
	const ifd0 = [...spec.image];
	if (spec.exif) ifd0.push({ tag: 0x8769, type: 'long', value: [0] });
	if (spec.gps) ifd0.push({ tag: 0x8825, type: 'long', value: [0] });
	const ifd1: TiffEntry[] | undefined = spec.thumbnail
		? [
				{ tag: 0x0103, type: 'short', value: [6] },
				{ tag: 0x0201, type: 'long', value: [0] },
				{ tag: 0x0202, type: 'long', value: [spec.thumbnail.length] },
			]
		: undefined;

	const blocks = [ifd0, spec.exif, spec.gps, ifd1];
	const blockSize = (entries?: TiffEntry[]) => {
		if (!entries) return 0;
		let size = 2 + entries.length * 12 + 4;
		for (const e of entries) {
			const { bytes } = entryBytes(e, little);
			if (bytes.length > 4) size += bytes.length + (bytes.length % 2);
		}
		return size;
	};
	const offsets: number[] = [];
	let at = 8;
	for (const block of blocks) {
		offsets.push(at);
		at += blockSize(block);
	}
	const thumbAt = at;
	const total = at + (spec.thumbnail?.length ?? 0);

	// Fill in pointers now that offsets are known.
	const setLong = (entries: TiffEntry[], tag: number, value: number) => {
		const e = entries.find((x) => x.tag === tag);
		if (e) e.value = [value];
	};
	setLong(ifd0, 0x8769, offsets[1]!);
	setLong(ifd0, 0x8825, offsets[2]!);
	if (ifd1) setLong(ifd1, 0x0201, thumbAt);

	const out = new Uint8Array(total);
	const view = new DataView(out.buffer);
	out.set(little ? [0x49, 0x49, 0x2a, 0x00] : [0x4d, 0x4d, 0x00, 0x2a]);
	view.setUint32(4, 8, little);

	blocks.forEach((entries, b) => {
		if (!entries) return;
		const start = offsets[b]!;
		view.setUint16(start, entries.length, little);
		let data = start + 2 + entries.length * 12 + 4;
		entries.forEach((entry, i) => {
			const p = start + 2 + i * 12;
			const { count, bytes } = entryBytes(entry, little);
			view.setUint16(p, entry.tag, little);
			view.setUint16(p + 2, TYPE_ID[entry.type], little);
			view.setUint32(p + 4, count, little);
			if (bytes.length <= 4) out.set(bytes, p + 8);
			else {
				view.setUint32(p + 8, data, little);
				out.set(bytes, data);
				data += bytes.length + (bytes.length % 2);
			}
		});
		// IFD0's "next IFD" points at IFD1 (the thumbnail).
		view.setUint32(start + 2 + entries.length * 12, b === 0 && ifd1 ? offsets[3]! : 0, little);
	});
	if (spec.thumbnail) out.set(spec.thumbnail, thumbAt);
	return out;
}

const bytesOf = (payload: Uint8Array | string) =>
	typeof payload === 'string' ? new TextEncoder().encode(payload) : payload;

/** A JPEG marker segment: FF <marker> <length> <payload>. */
export function jpegSegment(marker: number, payload: Uint8Array | string): Uint8Array {
	const body = bytesOf(payload);
	const length = body.length + 2;
	return concatBytes([new Uint8Array([0xff, marker, length >> 8, length & 0xff]), body]);
}

export const jpegApp1Exif = (tiff: Uint8Array) =>
	jpegSegment(0xe1, concatBytes([new TextEncoder().encode('Exif\0\0'), tiff]));

/** Fake "image data": a quantisation table, frame header, scan with stuffed bytes and a restart marker. */
export const JPEG_IMAGE_DATA = concatBytes([
	jpegSegment(0xdb, new Uint8Array(65)),
	jpegSegment(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
	jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
	new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff]),
]);

/** SOI + the given segments + image data + EOI (+ optional trailing bytes). */
export function buildJpeg(segments: Uint8Array[], trailing: Uint8Array = new Uint8Array()): Uint8Array {
	return concatBytes([
		new Uint8Array([0xff, 0xd8]),
		...segments,
		JPEG_IMAGE_DATA,
		new Uint8Array([0xff, 0xd9]),
		trailing,
	]);
}

export const JFIF_APP0 = jpegSegment(
	0xe0,
	new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
);

/** A PNG chunk with a correct CRC. */
export function pngChunk(type: string, data: Uint8Array | string): Uint8Array {
	const body = bytesOf(data);
	const typeBytes = new TextEncoder().encode(type);
	const head = new Uint8Array(8);
	new DataView(head.buffer).setUint32(0, body.length);
	head.set(typeBytes, 4);
	const crc = new Uint8Array(4);
	new DataView(crc.buffer).setUint32(0, crc32(concatBytes([typeBytes, body])));
	return concatBytes([head, body, crc]);
}

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const PNG_IHDR = pngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));

/** Signature + IHDR + the given chunks + one IDAT + IEND. */
export function buildPng(chunks: Uint8Array[], trailing: Uint8Array = new Uint8Array()): Uint8Array {
	return concatBytes([
		PNG_SIGNATURE,
		PNG_IHDR,
		...chunks,
		pngChunk('IDAT', new Uint8Array([1, 2, 3])),
		pngChunk('IEND', new Uint8Array()),
		trailing,
	]);
}

/** A RIFF chunk for WebP: FourCC, little-endian size, data, pad byte if odd. */
export function webpChunk(fourcc: string, data: Uint8Array | string): Uint8Array {
	const body = bytesOf(data);
	const head = new Uint8Array(8);
	head.set(new TextEncoder().encode(fourcc.padEnd(4, ' ')));
	new DataView(head.buffer).setUint32(4, body.length, true);
	return concatBytes([head, body, new Uint8Array(body.length % 2)]);
}

/** An extended WebP (VP8X) with the given flags and chunks around a VP8L image chunk. */
export function buildWebp(flags: number, before: Uint8Array[], after: Uint8Array[] = []): Uint8Array {
	const vp8x = new Uint8Array(10);
	vp8x[0] = flags;
	const body = concatBytes([
		new TextEncoder().encode('WEBP'),
		webpChunk('VP8X', vp8x),
		...before,
		webpChunk('VP8L', new Uint8Array([0x2f, 0, 0, 0, 0])),
		...after,
	]);
	const head = new Uint8Array(8);
	head.set(new TextEncoder().encode('RIFF'));
	new DataView(head.buffer).setUint32(4, body.length, true);
	return concatBytes([head, body]);
}
