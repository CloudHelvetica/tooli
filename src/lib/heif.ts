/**
 * Reads the structure of HEIF / HEIC files (ISO/IEC 23008-12), the format iPhones save photos in:
 * which images a file holds, which one is the main ("primary") image, and its EXIF block.
 * Pure functions, no DOM. Decoding pixels is left to the browser or to heic-to (see ~/lib/heic).
 *
 * A HEIF file is a tree of "boxes" (size + four-letter type). The `meta` box lists items
 * (`iinf`), where their bytes are (`iloc`), how they relate (`iref`: thumbnails, depth maps,
 * grid tiles, EXIF) and their properties (`iprp`: size, rotation…).
 */
import { getTag, parseTiff, unwrapExif, type ExifData } from './exif';

export interface HeifImage {
	id: number;
	/** Four-letter item type: "hvc1" (HEVC), "grid" (tiled), "av01"… */
	type: string;
	/** Display size, after any rotation in the file. Absent if the file doesn't say. */
	width?: number;
	height?: number;
	primary: boolean;
}

export interface HeifInfo {
	/** Major brand from the `ftyp` box, e.g. "heic". */
	brand: string;
	brands: string[];
	primaryId: number;
	/** Top-level images in file order: not thumbnails, depth maps or grid tiles. */
	images: HeifImage[];
	thumbnails: number;
	/** Auxiliary images (alpha, depth map, HDR gain map…), by their `auxC` type. */
	auxiliary: string[];
	/** The primary image's EXIF (TIFF bytes), if any. */
	exif?: Uint8Array;
	/** Whether the file carries XMP metadata. */
	xmp: boolean;
	/** Where every EXIF and XMP item's bytes are, for blanking them. */
	metadata: HeifMetadata[];
	/** Whether an embedded (ICC) colour profile is used. */
	profile: boolean;
}

export interface HeifMetadata {
	kind: 'exif' | 'xmp';
	/** Byte ranges in the file, `end` not included. More than one if the item is split up. */
	ranges: { start: number; end: number }[];
	/** Set when the item has data, but stored in a way (`construction_method`) we don't read. */
	unreachable?: true;
}

const HEVC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const GENERIC_BRANDS = new Set(['mif1', 'msf1', 'mif2', 'miaf']);
const AV1_BRANDS = new Set(['avif', 'avis']);
const IMAGE_TYPES = new Set(['hvc1', 'hev1', 'grid', 'iden', 'iovl', 'av01', 'jpeg', 'j2k1', 'unci', 'vvc1']);
const MAX_ITEMS = 10_000;

interface Box {
	type: string;
	/** Offset of the box body (after size and type). */
	start: number;
	end: number;
}

function fourcc(bytes: Uint8Array, at: number): string {
	return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
}

const invalid = (detail: string) => new Error(`This HEIC/HEIF file is damaged (${detail}).`);

/** The boxes between `start` and `end`. Stops at a box that would run past `end`. */
function boxes(bytes: Uint8Array, start: number, end: number): Box[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out: Box[] = [];
	let at = start;
	while (at + 8 <= end) {
		let size = view.getUint32(at);
		const type = fourcc(bytes, at + 4);
		let header = 8;
		if (size === 1) {
			if (at + 16 > end) break;
			size = Number(view.getBigUint64(at + 8));
			header = 16;
		} else if (size === 0) {
			size = end - at;
		}
		if (size < header || at + size > end) break;
		out.push({ type, start: at + header, end: at + size });
		at += size;
	}
	return out;
}

/** The `ftyp` brands, or null if the file doesn't start with one. */
function readBrands(bytes: Uint8Array): { brand: string; brands: string[] } | null {
	if (bytes.length < 16 || fourcc(bytes, 4) !== 'ftyp') return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const size = Math.min(view.getUint32(0), bytes.length);
	const brand = fourcc(bytes, 8);
	const brands = [brand];
	for (let at = 16; at + 4 <= size; at += 4) brands.push(fourcc(bytes, at));
	return { brand, brands };
}

/**
 * Whether `bytes` (the start of a file is enough) is a HEIC: HEIF holding HEVC images, which
 * only Safari can open. AVIF also uses HEIF but every current browser decodes it.
 */
export function isHeic(bytes: Uint8Array): boolean {
	const ftyp = readBrands(bytes);
	if (!ftyp) return false;
	if (ftyp.brands.some((b) => HEVC_BRANDS.has(b))) return true;
	if (ftyp.brands.some((b) => AV1_BRANDS.has(b))) return false;
	return GENERIC_BRANDS.has(ftyp.brand);
}

interface Location {
	method: number;
	baseOffset: number;
	extents: { offset: number; length: number }[];
}

class Reader {
	private view: DataView;
	constructor(
		private bytes: Uint8Array,
		public at: number,
		private end: number,
	) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}
	need(n: number) {
		if (this.at + n > this.end) throw invalid('a box is cut short');
	}
	u8() {
		this.need(1);
		return this.bytes[this.at++]!;
	}
	u16() {
		this.need(2);
		const v = this.view.getUint16(this.at);
		this.at += 2;
		return v;
	}
	u32() {
		this.need(4);
		const v = this.view.getUint32(this.at);
		this.at += 4;
		return v;
	}
	/** An unsigned integer of 0, 4 or 8 bytes, as `iloc` uses. */
	sized(n: number) {
		if (n === 0) return 0;
		if (n === 4) return this.u32();
		if (n === 8) {
			this.need(8);
			const v = Number(this.view.getBigUint64(this.at));
			this.at += 8;
			return v;
		}
		throw invalid(`unsupported field size ${n}`);
	}
	fourcc() {
		this.need(4);
		const v = fourcc(this.bytes, this.at);
		this.at += 4;
		return v;
	}
	/** A NUL-terminated UTF-8 string (or the rest of the box if unterminated). */
	string() {
		let stop = this.at;
		while (stop < this.end && this.bytes[stop] !== 0) stop++;
		const text = new TextDecoder().decode(this.bytes.subarray(this.at, stop));
		this.at = Math.min(stop + 1, this.end);
		return text;
	}
	get left() {
		return this.end - this.at;
	}
}

/** Read the image list, primary image and EXIF of a HEIF file. Throws for other files. */
export function readHeif(bytes: Uint8Array): HeifInfo {
	const ftyp = readBrands(bytes);
	if (!ftyp) throw new Error('Not a HEIC or HEIF file.');
	const top = boxes(bytes, 0, bytes.length);
	const meta = top.find((b) => b.type === 'meta');
	if (!meta) throw invalid('it has no image list');
	const children = boxes(bytes, meta.start + 4, meta.end);
	const child = (type: string) => children.find((b) => b.type === type);

	// pitm: the primary item.
	let primaryId = 0;
	const pitm = child('pitm');
	if (pitm) {
		const r = new Reader(bytes, pitm.start, pitm.end);
		const version = r.u8();
		r.at += 3;
		primaryId = version === 0 ? r.u16() : r.u32();
	}

	// iinf: item ids, types and the hidden flag.
	const items: { id: number; type: string; hidden: boolean; contentType: string }[] = [];
	const iinf = child('iinf');
	if (iinf) {
		const r = new Reader(bytes, iinf.start, iinf.end);
		const version = r.u8();
		r.at += 3;
		r.at += version === 0 ? 2 : 4; // entry count; the boxes themselves are authoritative
		for (const infe of boxes(bytes, r.at, iinf.end)) {
			if (infe.type !== 'infe' || items.length >= MAX_ITEMS) continue;
			const e = new Reader(bytes, infe.start, infe.end);
			const v = e.u8();
			const flags = (e.u8() << 16) | e.u16();
			if (v < 2) {
				const id = e.u16();
				items.push({ id, type: 'mime', hidden: false, contentType: '' });
				continue;
			}
			const id = v === 2 ? e.u16() : e.u32();
			e.u16(); // protection index
			const type = e.fourcc();
			e.string(); // item name
			const contentType = type === 'mime' ? e.string() : '';
			items.push({ id, type, hidden: (flags & 1) === 1, contentType });
		}
	}

	// iref: relations between items.
	const refs: { type: string; from: number; to: number[] }[] = [];
	const iref = child('iref');
	if (iref) {
		const r = new Reader(bytes, iref.start, iref.end);
		const version = r.u8();
		r.at += 3;
		for (const ref of boxes(bytes, r.at, iref.end)) {
			const e = new Reader(bytes, ref.start, ref.end);
			const from = version === 0 ? e.u16() : e.u32();
			const count = e.u16();
			const to: number[] = [];
			for (let i = 0; i < count && e.left > 0; i++) to.push(version === 0 ? e.u16() : e.u32());
			refs.push({ type: ref.type, from, to });
		}
	}

	// iprp: properties (ipco) and which items they apply to (ipma).
	const props: Box[] = [];
	const assoc = new Map<number, number[]>();
	const iprp = child('iprp');
	if (iprp) {
		const parts = boxes(bytes, iprp.start, iprp.end);
		const ipco = parts.find((b) => b.type === 'ipco');
		if (ipco) props.push(...boxes(bytes, ipco.start, ipco.end));
		const ipma = parts.find((b) => b.type === 'ipma');
		if (ipma) {
			const r = new Reader(bytes, ipma.start, ipma.end);
			const version = r.u8();
			const flags = (r.u8() << 16) | r.u16();
			const count = r.u32();
			for (let i = 0; i < count && r.left > 0 && i < MAX_ITEMS; i++) {
				const id = version < 1 ? r.u16() : r.u32();
				const n = r.u8();
				const list: number[] = [];
				for (let j = 0; j < n; j++) list.push(flags & 1 ? r.u16() & 0x7fff : r.u8() & 0x7f);
				assoc.set(id, list);
			}
		}
	}
	const propsOf = (id: number) =>
		(assoc.get(id) ?? []).map((index) => props[index - 1]).filter((p): p is Box => !!p);

	// iloc: where each item's bytes are.
	const locations = new Map<number, Location>();
	const iloc = child('iloc');
	if (iloc) {
		const r = new Reader(bytes, iloc.start, iloc.end);
		const version = r.u8();
		r.at += 3;
		const sizes = r.u8();
		const more = r.u8();
		const offsetSize = sizes >> 4;
		const lengthSize = sizes & 15;
		const baseSize = more >> 4;
		const indexSize = version === 1 || version === 2 ? more & 15 : 0;
		const count = version < 2 ? r.u16() : r.u32();
		for (let i = 0; i < count && i < MAX_ITEMS; i++) {
			const id = version < 2 ? r.u16() : r.u32();
			const method = version === 1 || version === 2 ? r.u16() & 15 : 0;
			r.u16(); // data reference index
			const baseOffset = r.sized(baseSize);
			const extentCount = r.u16();
			const extents = [];
			for (let j = 0; j < extentCount; j++) {
				if (indexSize) r.sized(indexSize);
				const offset = r.sized(offsetSize);
				const length = r.sized(lengthSize);
				extents.push({ offset, length });
			}
			locations.set(id, { method, baseOffset, extents });
		}
	}
	const idat = child('idat');

	function itemRanges(id: number): { start: number; end: number }[] {
		const loc = locations.get(id);
		if (!loc) return [];
		const source = loc.method === 1 ? idat : loc.method === 0 ? { start: 0, end: bytes.length } : undefined;
		if (!source) return [];
		return loc.extents.map(({ offset, length }) => {
			const start = source.start + loc.baseOffset + offset;
			const end = length === 0 ? source.end : start + length;
			if (start < source.start || end > source.end || start > end)
				throw invalid('an item points outside the file');
			return { start, end };
		});
	}

	function itemData(id: number): Uint8Array | undefined {
		const parts = itemRanges(id).map(({ start, end }) => bytes.subarray(start, end));
		if (!parts.length) return undefined;
		if (parts.length === 1) return parts[0];
		const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
		let at = 0;
		for (const p of parts) {
			out.set(p, at);
			at += p.length;
		}
		return out;
	}

	const fromOf = (type: string) => new Set(refs.filter((r) => r.type === type).map((r) => r.from));
	const thumbs = fromOf('thmb');
	const aux = fromOf('auxl');
	const tiles = new Set(refs.filter((r) => r.type === 'dimg').flatMap((r) => r.to));

	const images: HeifImage[] = [];
	for (const item of items) {
		if (!IMAGE_TYPES.has(item.type) || item.hidden) continue;
		if (thumbs.has(item.id) || aux.has(item.id) || tiles.has(item.id)) continue;
		const image: HeifImage = { id: item.id, type: item.type, primary: item.id === primaryId };
		let rotated = false;
		for (const prop of propsOf(item.id)) {
			if (prop.type === 'ispe' && prop.end - prop.start >= 12) {
				const r = new Reader(bytes, prop.start + 4, prop.end);
				image.width = r.u32();
				image.height = r.u32();
			} else if (prop.type === 'irot' && prop.end > prop.start) {
				rotated = (bytes[prop.start]! & 1) === 1; // 90° or 270°
			}
		}
		if (rotated && image.width !== undefined) [image.width, image.height] = [image.height, image.width];
		images.push(image);
	}
	// A file whose pitm names a missing item still opens: libheif falls back to the first image.
	if (images.length && !images.some((i) => i.primary)) {
		images[0]!.primary = true;
		primaryId = images[0]!.id;
	}

	const auxiliary: string[] = [];
	for (const id of aux) {
		const auxC = propsOf(id).find((p) => p.type === 'auxC');
		auxiliary.push(auxC ? new Reader(bytes, auxC.start + 4, auxC.end).string() : 'unknown');
	}

	// EXIF: the Exif item describing the primary image, else any Exif item.
	const exifItems = items.filter((i) => i.type === 'Exif');
	const describes = (id: number) =>
		refs.some((r) => r.type === 'cdsc' && r.from === id && r.to.includes(primaryId));
	const exifItem = exifItems.find((i) => describes(i.id)) ?? exifItems[0];
	let exif: Uint8Array | undefined;
	if (exifItem) {
		const data = itemData(exifItem.id);
		if (data && data.length >= 4) {
			const skip = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
			if (4 + skip < data.length) exif = unwrapExif(data.subarray(4 + skip));
		}
	}
	const isXmp = (i: (typeof items)[number]) => i.type === 'mime' && /rdf\+xml/i.test(i.contentType);
	const metadata: HeifMetadata[] = items
		.filter((i) => i.type === 'Exif' || isXmp(i))
		.map((i) => {
			const ranges = itemRanges(i.id);
			const unreachable = !ranges.length && !!locations.get(i.id)?.extents.length;
			return { kind: i.type === 'Exif' ? 'exif' : 'xmp', ranges, ...(unreachable && { unreachable }) };
		});
	const profile = props.some(
		(p) => p.type === 'colr' && p.end - p.start >= 4 && /^(prof|rICC)$/.test(fourcc(bytes, p.start)),
	);

	return {
		brand: ftyp.brand,
		brands: ftyp.brands,
		primaryId,
		images,
		thumbnails: thumbs.size,
		auxiliary,
		exif,
		xmp: items.some(isXmp),
		metadata,
		profile,
	};
}

/** Top-level boxes that never hold part of the still image: vendor data, content credentials, video. */
const EXTRA_BOXES: Record<string, string> = {
	uuid: 'Vendor data or content credentials',
	mpvd: 'Motion photo video',
	sefd: 'Samsung data',
};

/** An EXIF item with nothing in it: the offset to its TIFF header, then an empty directory. */
const EMPTY_EXIF = [0, 0, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const EMPTY_XMP = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');

/**
 * A copy of the file with its EXIF, XMP and vendor boxes overwritten. Nothing moves, so the image
 * data and the offsets that point to it stay as they are and nothing is re-encoded.
 */
export function blankHeifMetadata(bytes: Uint8Array): {
	bytes: Uint8Array;
	info: HeifInfo;
	removed: { label: string; size: number }[];
} {
	const info = readHeif(bytes);
	const out = bytes.slice();
	const removed: { label: string; size: number }[] = [];
	for (const { kind, ranges, unreachable } of info.metadata) {
		// Better no file than one that only looks clean.
		if (unreachable) throw new Error("This image stores its metadata in a way Tooli can't remove.");
		const size = ranges.reduce((sum, r) => sum + r.end - r.start, 0);
		if (!size) continue;
		for (const { start, end } of ranges) out.fill(kind === 'xmp' ? 0x20 : 0, start, end);
		const empty = kind === 'xmp' ? EMPTY_XMP : EMPTY_EXIF;
		const [first] = ranges;
		if (first!.end - first!.start >= empty.length) out.set(empty, first!.start);
		removed.push({ label: kind === 'xmp' ? 'XMP' : 'EXIF', size });
	}
	const top = boxes(bytes, 0, bytes.length);
	// Animations keep a second set of metadata in their track list.
	const movie = top.find((box) => box.type === 'moov');
	if (movie && hasBox(bytes, movie, ['udta', 'meta']))
		throw new Error("This is an animation with metadata in its video track, which Tooli can't remove.");
	let end = top.at(-1)?.end ?? 0;
	if (end + 8 <= bytes.length && /^(mdat|meta|moov|free|skip)$/.test(fourcc(bytes, end + 4)))
		throw invalid('it is cut short');
	if (end < bytes.length) removed.push({ label: 'Data after the image', size: bytes.length - end });
	for (const box of top.toReversed()) {
		const label = EXTRA_BOXES[box.type];
		if (!label) continue;
		removed.push({ label, size: box.end - box.start });
		// Cut it off the end of the file, or leave free space where it was.
		if (box.end === end) {
			end = headerStart(top, box);
		} else {
			out.fill(0, box.start, box.end);
			out.set([0x66, 0x72, 0x65, 0x65], headerStart(top, box) + 4); // "free"
		}
	}
	return { bytes: out.subarray(0, end), info, removed };
}

/** Whether the bytes of a box mention any of these box types, at any depth. */
function hasBox(bytes: Uint8Array, { start, end }: Box, types: string[]): boolean {
	for (let i = start; i + 4 <= end; i++) if (types.includes(fourcc(bytes, i))) return true;
	return false;
}

/** Where a top-level box's size field is: right after the box before it. */
function headerStart(top: Box[], box: Box): number {
	const index = top.indexOf(box);
	return index === 0 ? 0 : top[index - 1]!.end;
}

/**
 * A copy of the file with another item marked as primary, so decoders that only read the
 * primary image (like heic-to) decode that one instead.
 */
export function withPrimaryItem(bytes: Uint8Array, id: number): Uint8Array {
	const meta = boxes(bytes, 0, bytes.length).find((b) => b.type === 'meta');
	const pitm = meta && boxes(bytes, meta.start + 4, meta.end).find((b) => b.type === 'pitm');
	if (!pitm || pitm.end - pitm.start < 6) throw invalid('it has no primary image entry');
	const copy = bytes.slice();
	const view = new DataView(copy.buffer);
	if (copy[pitm.start] === 0) {
		if (id > 0xffff) throw new Error('This image cannot be selected.');
		view.setUint16(pitm.start + 4, id);
	} else {
		if (pitm.end - pitm.start < 8) throw invalid('the primary image entry is cut short');
		view.setUint32(pitm.start + 4, id);
	}
	return copy;
}

/** What the EXIF says about where and with what a photo was taken. */
export interface PhotoDetails {
	location?: { latitude: number; longitude: number };
	camera?: string;
	date?: string;
}

/** Summarise EXIF from a HEIF file: location, camera and date. Unreadable EXIF gives {}. */
export function photoDetails(tiff: Uint8Array | undefined): PhotoDetails {
	if (!tiff) return {};
	let exif: ExifData;
	try {
		exif = parseTiff(tiff);
	} catch {
		return {};
	}
	const out: PhotoDetails = {};
	const coordinate = (value: unknown, ref: unknown) => {
		if (!Array.isArray(value) || value.length < 3 || value.some((n) => !Number.isFinite(n))) return undefined;
		const deg = value[0]! + value[1]! / 60 + value[2]! / 3600;
		return ref === 'S' || ref === 'W' ? -deg : deg;
	};
	const lat = coordinate(getTag(exif, 'gps', 2), getTag(exif, 'gps', 1));
	const lon = coordinate(getTag(exif, 'gps', 4), getTag(exif, 'gps', 3));
	if (lat !== undefined && lon !== undefined && (lat !== 0 || lon !== 0)) {
		out.location = { latitude: lat, longitude: lon };
	}
	const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
	const make = text(getTag(exif, 'image', 0x010f));
	const model = text(getTag(exif, 'image', 0x0110));
	const camera = model.startsWith(make) ? model : [make, model].filter(Boolean).join(' ');
	if (camera) out.camera = camera;
	const date = text(getTag(exif, 'exif', 0x9003)) || text(getTag(exif, 'image', 0x0132));
	if (date) out.date = date;
	return out;
}
