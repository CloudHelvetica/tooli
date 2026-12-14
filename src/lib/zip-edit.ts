/**
 * Edit a ZIP archive without repacking it: leave entries out, give others new contents, and copy
 * every other entry exactly as it is (header, compressed data and data descriptor). For documents
 * that are ZIP files (Office Open XML, OpenDocument, EPUB…): re-compressing untouched parts would
 * change them for nothing, and entry order matters (an OpenDocument's stored `mimetype` comes first).
 * Pure apart from the platform's CompressionStream (Node and browsers).
 */
import { bytesSource, readZip, type ZipItem } from './unzip';
import { concatBytes, crc32 } from './zip';

export interface ZipEdits {
	/** New contents for entries, by name. Deflated unless that makes them larger. */
	replace?: ReadonlyMap<string, Uint8Array>;
	/** Names of entries to leave out. */
	remove?: ReadonlySet<string>;
	/**
	 * Give every entry this modification time and drop extended timestamp fields, so the archive
	 * doesn't record when its parts were last saved. Only the headers change, not the data.
	 */
	date?: Date;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_DESCRIPTOR = 0x08074b50;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
/** Extra fields that hold timestamps: extended (UT), NTFS, Info-ZIP Unix (UX) and PKWARE Unix. */
const TIME_FIELDS = new Set([0x5455, 0x000a, 0x5855, 0x000d]);

const damaged = (detail: string) => new Error(`This file is damaged (${detail}).`);

/** Compress with raw DEFLATE, as stored in ZIP entries. */
export async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** DOS time and date fields, as in ZIP headers (local time, two-second resolution, 1980–2107). */
export function dosTime(date: Date): { time: number; day: number } {
	const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
		day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

/** The extra-field blocks of a header, minus those `drop` picks. Malformed tails are kept as they are. */
function filterExtra(extra: Uint8Array, drop: (id: number) => boolean): Uint8Array {
	const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
	const kept: Uint8Array[] = [];
	let at = 0;
	while (at + 4 <= extra.length) {
		const end = at + 4 + view.getUint16(at + 2, true);
		if (end > extra.length) break;
		if (!drop(view.getUint16(at, true))) kept.push(extra.subarray(at, end));
		at = end;
	}
	if (at < extra.length) kept.push(extra.subarray(at));
	return concatBytes(kept);
}

/** A header: its fixed-size part (copied, so it can be patched) and the variable fields after it. */
interface Header {
	fixed: Uint8Array;
	view: DataView;
	name: Uint8Array;
	extra: Uint8Array;
	comment: Uint8Array;
}

function header(bytes: Uint8Array, at: number, fixedSize: number, lengths: number[]): Header {
	const fixed = bytes.slice(at, at + fixedSize);
	const view = new DataView(fixed.buffer);
	const [nameLength = 0, extraLength = 0, commentLength = 0] = lengths.map((offset) =>
		view.getUint16(offset, true),
	);
	let p = at + fixedSize;
	const take = (n: number) => bytes.subarray(p, (p += n));
	return { fixed, view, name: take(nameLength), extra: take(extraLength), comment: take(commentLength) };
}

/** Serialise a header, updating its length fields. */
function serialise(h: Header, lengths: number[]): Uint8Array {
	const values = [h.name.length, h.extra.length, h.comment.length];
	lengths.forEach((offset, i) => h.view.setUint16(offset, values[i]!, true));
	return concatBytes([h.fixed, h.name, h.extra, h.comment]);
}

const LOCAL_LENGTHS = [26, 28];
const CENTRAL_LENGTHS = [28, 30, 32];

/** Where an entry's stored bytes end: after its compressed data and any data descriptor. */
function entryEnd(bytes: Uint8Array, item: ZipItem, dataStart: number): number {
	let end = dataStart + item.compressedSize;
	if (item.flags & FLAG_DESCRIPTOR) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const signed = end + 4 <= bytes.length && view.getUint32(end, true) === SIG_DESCRIPTOR;
		end += signed ? 16 : 12;
	}
	if (end > bytes.length) throw damaged(`"${item.name}" is cut short`);
	return end;
}

/**
 * Apply `edits` to the archive in `bytes`. Entries keep their order; those not replaced keep their
 * exact bytes (apart from timestamps when `edits.date` is set). Throws a readable error for
 * archives it can't rewrite safely (ZIP64, encrypted entries being replaced).
 */
export async function editZip(bytes: Uint8Array, edits: ZipEdits): Promise<Uint8Array> {
	const archive = await readZip(bytesSource(bytes));
	if (archive.zip64) throw new Error('This file is too large to edit (it uses ZIP64).');
	const replace = edits.replace ?? new Map<string, Uint8Array>();
	const remove = edits.remove ?? new Set<string>();
	const stamp = edits.date ? dosTime(edits.date) : undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	const out: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;

	for (const item of archive.items) {
		if (remove.has(item.name)) continue;
		if (item.offset + 30 > bytes.length || view.getUint32(item.offset, true) !== SIG_LOCAL) {
			throw damaged(`"${item.name}" has no file header`);
		}
		const local = header(bytes, item.offset, 30, LOCAL_LENGTHS);
		const central = header(item.record, 0, 46, CENTRAL_LENGTHS);
		if (central.view.getUint32(0, true) !== SIG_CENTRAL) throw damaged(`"${item.name}" is unreadable`);
		const dataStart = item.offset + 30 + local.name.length + local.extra.length;
		let data = bytes.subarray(dataStart, entryEnd(bytes, item, dataStart));

		const contents = replace.get(item.name);
		if (contents) {
			if (item.encryption !== 'none') throw new Error(`"${item.name}" is encrypted, so it can't be changed.`);
			const packed = await deflateRaw(contents);
			const deflate = packed.length < contents.length;
			data = deflate ? packed : contents;
			const crc = crc32(contents);
			const flags = item.flags & FLAG_UTF8;
			for (const [h, base] of [
				[local, 4],
				[central, 6],
			] as const) {
				h.view.setUint16(base, deflate ? 20 : 10, true); // version needed
				h.view.setUint16(base + 2, flags, true);
				h.view.setUint16(base + 4, deflate ? 8 : 0, true);
				h.view.setUint32(base + 10, crc, true);
				h.view.setUint32(base + 14, data.length, true);
				h.view.setUint32(base + 18, contents.length, true);
			}
			// Size fields would be stale; extra fields with sizes (ZIP64) don't apply to small entries.
			local.extra = filterExtra(local.extra, (id) => id === 0x0001);
			central.extra = filterExtra(central.extra, (id) => id === 0x0001);
		}
		if (stamp) {
			for (const [h, base] of [
				[local, 10],
				[central, 12],
			] as const) {
				h.view.setUint16(base, stamp.time, true);
				h.view.setUint16(base + 2, stamp.day, true);
				h.extra = filterExtra(h.extra, (id) => TIME_FIELDS.has(id));
			}
		}

		const localBytes =
			contents || stamp ? serialise(local, LOCAL_LENGTHS) : bytes.subarray(item.offset, dataStart);
		central.view.setUint32(42, offset, true);
		out.push(localBytes, data);
		centrals.push(contents || stamp ? serialise(central, CENTRAL_LENGTHS) : patchOffset(item.record, offset));
		offset += localBytes.length + data.length;
	}

	const centralDirectory = concatBytes(centrals);
	const comment = new TextEncoder().encode(archive.comment);
	const end = new Uint8Array(22 + comment.length);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, centrals.length, true);
	ev.setUint16(10, centrals.length, true);
	ev.setUint32(12, centralDirectory.length, true);
	ev.setUint32(16, offset, true);
	ev.setUint16(20, comment.length, true);
	end.set(comment, 22);
	return concatBytes([...out, centralDirectory, end]);
}

/** A copy of a central directory record pointing at a new local header offset. */
function patchOffset(record: Uint8Array, offset: number): Uint8Array {
	const copy = record.slice();
	new DataView(copy.buffer).setUint32(42, offset, true);
	return copy;
}
