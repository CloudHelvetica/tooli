/**
 * Builds HEIF container fixtures for unit tests: valid box structure, placeholder image data.
 */
import { concatBytes } from '../zip';

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

export const u8 = (...values: number[]) => Uint8Array.from(values);
export function u16(...values: number[]): Uint8Array {
	const out = new Uint8Array(values.length * 2);
	values.forEach((v, i) => new DataView(out.buffer).setUint16(i * 2, v));
	return out;
}
export function u32(...values: number[]): Uint8Array {
	const out = new Uint8Array(values.length * 4);
	values.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v));
	return out;
}
/** A NUL-terminated string. */
export const cstr = (text: string) => concatBytes([new TextEncoder().encode(text), u8(0)]);

export function box(type: string, ...parts: Uint8Array[]): Uint8Array {
	const body = concatBytes(parts);
	return concatBytes([u32(8 + body.length), latin1(type), body]);
}

export function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
	return box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
}

/** `ispe` (size) property. */
export const ispe = (width: number, height: number) => fullBox('ispe', 0, 0, u32(width, height));
/** `irot` property: quarter turns anticlockwise. */
export const irot = (turns: number) => box('irot', u8(turns & 3));
/** `auxC` property naming an auxiliary image's purpose. */
export const auxC = (type: string) => fullBox('auxC', 0, 0, cstr(type));

export interface HeifItemSpec {
	id: number;
	type: string;
	hidden?: boolean;
	data?: Uint8Array;
	props?: Uint8Array[];
	/** For `mime` items. */
	contentType?: string;
}

export interface HeifSpec {
	/** Major brand first. Default: heic, mif1, heic. */
	brands?: string[];
	primary?: number;
	pitmVersion?: 0 | 1;
	items: HeifItemSpec[];
	refs?: { type: string; from: number; to: number[] }[];
	/** iloc version 1 with item data in an `idat` box (construction method 1). */
	idat?: boolean;
	/** 16-bit property indices in `ipma`. */
	largeIpma?: boolean;
}

export function buildHeif(spec: HeifSpec): Uint8Array {
	const [major = 'heic', ...compatible] = spec.brands ?? ['heic', 'mif1', 'heic'];
	const ftyp = box('ftyp', latin1(major), u32(0), ...compatible.map(latin1));
	const items = spec.items;
	const data = items.map((i) => i.data ?? u8(0, 0, 0, 1, 0x26, 0x01));

	const infe = items.map((i) =>
		fullBox(
			'infe',
			2,
			i.hidden ? 1 : 0,
			u16(i.id, 0),
			latin1(i.type),
			cstr(''),
			...(i.type === 'mime' ? [cstr(i.contentType ?? '')] : []),
		),
	);
	const iinf = fullBox('iinf', 0, 0, u16(items.length), ...infe);
	const pitm =
		spec.pitmVersion === 1
			? fullBox('pitm', 1, 0, u32(spec.primary ?? 1))
			: fullBox('pitm', 0, 0, u16(spec.primary ?? 1));
	const iref = spec.refs?.length
		? fullBox('iref', 0, 0, ...spec.refs.map((r) => box(r.type, u16(r.from, r.to.length, ...r.to))))
		: new Uint8Array();

	const props: Uint8Array[] = [];
	const ipmaEntries: Uint8Array[] = [];
	for (const item of items) {
		const indices = (item.props ?? []).map((p) => props.push(p));
		const encoded = spec.largeIpma ? u16(...indices) : u8(...indices);
		ipmaEntries.push(concatBytes([u16(item.id), u8(indices.length), encoded]));
	}
	const iprp = box(
		'iprp',
		box('ipco', ...props),
		fullBox('ipma', 0, spec.largeIpma ? 1 : 0, u32(items.length), ...ipmaEntries),
	);

	const iloc = (base: number) => {
		let offset = base;
		const entries = items.map((item, n) => {
			const entry = spec.idat
				? concatBytes([u16(item.id), u16(1), u16(0), u16(1), u32(offset), u32(data[n]!.length)])
				: concatBytes([u16(item.id), u16(0), u16(1), u32(offset), u32(data[n]!.length)]);
			offset += data[n]!.length;
			return entry;
		});
		// offset_size 4, length_size 4, base_offset_size 0, index_size 0
		return fullBox('iloc', spec.idat ? 1 : 0, 0, u8(0x44, 0x00), u16(items.length), ...entries);
	};
	const hdlr = fullBox('hdlr', 0, 0, u32(0), latin1('pict'), u32(0, 0, 0), cstr(''));
	const payload = concatBytes(data);
	const meta = (base: number) =>
		fullBox(
			'meta',
			0,
			0,
			hdlr,
			pitm,
			iloc(base),
			iinf,
			iref,
			iprp,
			...(spec.idat ? [box('idat', payload)] : []),
		);
	if (spec.idat) return concatBytes([ftyp, meta(0)]);
	const metaLength = meta(0).length;
	const mdatStart = ftyp.length + metaLength + 8;
	return concatBytes([ftyp, meta(mdatStart), box('mdat', payload)]);
}
