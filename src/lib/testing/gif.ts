/**
 * A small, independent GIF reader for unit tests: parses the blocks, decodes LZW and composes
 * frames the way browsers show them, so tests can check what an encoder really wrote.
 */

export interface GifFrame {
	left: number;
	top: number;
	width: number;
	height: number;
	/** Hundredths of a second. */
	delay: number;
	disposal: number;
	transparentIndex: number | null;
	/** The colour table this frame uses (local, or the global one). */
	palette: [number, number, number][];
	hasLocalPalette: boolean;
	indices: Uint8Array;
}

export interface Gif {
	width: number;
	height: number;
	globalPalette: [number, number, number][] | null;
	/** The NETSCAPE loop count (0 = forever), or null when the file has none (plays once). */
	loopCount: number | null;
	frames: GifFrame[];
}

function lzwDecode(minCodeSize: number, data: Uint8Array, pixelCount: number): Uint8Array {
	const out = new Uint8Array(pixelCount);
	const clear = 1 << minCodeSize;
	const end = clear + 1;
	let codeSize = minCodeSize + 1;
	let dict: number[][] = [];
	const reset = () => {
		dict = Array.from({ length: clear + 2 }, (_, i) => (i < clear ? [i] : []));
		codeSize = minCodeSize + 1;
	};
	reset();
	let bitPos = 0;
	let written = 0;
	let prev: number[] | null = null;
	const read = (): number => {
		let code = 0;
		for (let i = 0; i < codeSize; i++) {
			const byte = data[(bitPos + i) >> 3] ?? 0;
			code |= ((byte >> ((bitPos + i) & 7)) & 1) << i;
		}
		bitPos += codeSize;
		return code;
	};
	while (bitPos + codeSize <= data.length * 8) {
		const code = read();
		if (code === clear) {
			reset();
			prev = null;
			continue;
		}
		if (code === end) break;
		let entry: number[];
		if (code < dict.length) entry = dict[code]!;
		else if (code === dict.length && prev) entry = [...prev, prev[0]!];
		else throw new Error(`Bad LZW code ${code}`);
		for (const v of entry) if (written < pixelCount) out[written++] = v;
		if (prev && dict.length < 4096) dict.push([...prev, entry[0]!]);
		prev = entry;
		if (dict.length === 1 << codeSize && codeSize < 12) codeSize++;
	}
	if (written !== pixelCount) throw new Error(`LZW data had ${written} of ${pixelCount} pixels`);
	return out;
}

/** Parse a GIF file. Throws on anything malformed. */
export function readGif(bytes: Uint8Array): Gif {
	const text = (start: number, length: number) =>
		String.fromCharCode(...bytes.subarray(start, start + length));
	if (text(0, 6) !== 'GIF89a' && text(0, 6) !== 'GIF87a') throw new Error('Not a GIF');
	const u16 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8);
	const width = u16(6);
	const height = u16(8);
	const packed = bytes[10]!;
	let pos = 13;
	const table = (size: number) => {
		const colors: [number, number, number][] = [];
		for (let i = 0; i < size; i++, pos += 3) colors.push([bytes[pos]!, bytes[pos + 1]!, bytes[pos + 2]!]);
		return colors;
	};
	const globalPalette = packed & 0x80 ? table(2 << (packed & 7)) : null;
	const subBlocks = () => {
		const parts: number[] = [];
		for (let size = bytes[pos++]!; size; size = bytes[pos++]!) {
			parts.push(...bytes.subarray(pos, pos + size));
			pos += size;
		}
		return new Uint8Array(parts);
	};
	const frames: GifFrame[] = [];
	let loopCount: number | null = null;
	let control = { delay: 0, disposal: 0, transparentIndex: null as number | null };
	for (;;) {
		const block = bytes[pos++];
		if (block === 0x3b) break;
		if (block === 0x21) {
			const label = bytes[pos++];
			if (label === 0xf9) {
				const flags = bytes[pos + 1]!;
				control = {
					disposal: (flags >> 2) & 7,
					delay: u16(pos + 2),
					transparentIndex: flags & 1 ? bytes[pos + 4]! : null,
				};
				pos += 6;
			} else if (label === 0xff) {
				const id = text(pos + 1, 11);
				pos += 12;
				const data = subBlocks();
				if (id === 'NETSCAPE2.0' && data[0] === 1) loopCount = data[1]! | (data[2]! << 8);
			} else {
				subBlocks();
			}
		} else if (block === 0x2c) {
			const left = u16(pos);
			const top = u16(pos + 2);
			const w = u16(pos + 4);
			const h = u16(pos + 6);
			const flags = bytes[pos + 8]!;
			pos += 9;
			if (flags & 0x40) throw new Error('Interlaced frames are not supported by this test reader');
			const local = flags & 0x80 ? table(2 << (flags & 7)) : null;
			const minCodeSize = bytes[pos++]!;
			const indices = lzwDecode(minCodeSize, subBlocks(), w * h);
			const palette = local ?? globalPalette;
			if (!palette) throw new Error('Frame without a colour table');
			frames.push({ left, top, width: w, height: h, ...control, palette, hasLocalPalette: !!local, indices });
			control = { delay: 0, disposal: 0, transparentIndex: null };
		} else {
			throw new Error(`Unexpected block 0x${(block ?? 0).toString(16)} at ${pos - 1}`);
		}
	}
	return { width, height, globalPalette, loopCount, frames };
}

/** The RGB pixels shown for each frame, composing transparency over what was there before. */
export function composeFrames(gif: Gif): Uint8Array[] {
	const canvas = new Uint8Array(gif.width * gif.height * 3);
	const shown: Uint8Array[] = [];
	for (const frame of gif.frames) {
		const before = frame.disposal === 3 ? canvas.slice() : null;
		for (let y = 0; y < frame.height; y++) {
			for (let x = 0; x < frame.width; x++) {
				const index = frame.indices[y * frame.width + x]!;
				if (index === frame.transparentIndex) continue;
				const color = frame.palette[index]!;
				const at = ((frame.top + y) * gif.width + frame.left + x) * 3;
				canvas[at] = color[0];
				canvas[at + 1] = color[1];
				canvas[at + 2] = color[2];
			}
		}
		shown.push(canvas.slice());
		if (frame.disposal === 2) {
			for (let y = 0; y < frame.height; y++) {
				canvas.fill(
					0,
					((frame.top + y) * gif.width + frame.left) * 3,
					((frame.top + y) * gif.width + frame.left + frame.width) * 3,
				);
			}
		} else if (before) {
			canvas.set(before);
		}
	}
	return shown;
}
