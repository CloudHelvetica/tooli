/** Reading text files whose encoding is unknown or was mixed up. */

/** What the TextDecoder label is, and what people call it. */
export const ENCODINGS = {
	'utf-8': 'UTF-8',
	'windows-1252': 'Western European (Windows-1252)',
	macintosh: 'Western European (old Mac)',
	'iso-8859-15': 'Western European (ISO 8859-15)',
	'windows-1250': 'Central European (Windows-1250)',
	'iso-8859-2': 'Central European (ISO 8859-2)',
	'windows-1251': 'Cyrillic (Windows-1251)',
	'koi8-r': 'Cyrillic (KOI8-R)',
	'windows-1253': 'Greek (Windows-1253)',
	'windows-1254': 'Turkish (Windows-1254)',
	'windows-1255': 'Hebrew (Windows-1255)',
	'windows-1256': 'Arabic (Windows-1256)',
	shift_jis: 'Japanese (Shift JIS)',
	'euc-jp': 'Japanese (EUC-JP)',
	gb18030: 'Chinese, simplified (GB 18030)',
	big5: 'Chinese, traditional (Big5)',
	'euc-kr': 'Korean (EUC-KR)',
	'utf-16le': 'UTF-16 (little endian)',
	'utf-16be': 'UTF-16 (big endian)',
} as const;
export type Encoding = keyof typeof ENCODINGS;

/** Work out the encoding from the bytes: a byte order mark, valid UTF-8, or else Windows-1252. */
export function detectEncoding(bytes: Uint8Array): Encoding {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
	// UTF-16 without a mark: every other byte of mostly Latin text is zero.
	const sample = bytes.subarray(0, 4096);
	let even = 0;
	let odd = 0;
	sample.forEach((byte, i) => {
		if (byte === 0) i % 2 ? odd++ : even++;
	});
	if (odd > sample.length * 0.2 && even < odd / 10) return 'utf-16le';
	if (even > sample.length * 0.2 && odd < even / 10) return 'utf-16be';
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return 'utf-8';
	} catch {
		return 'windows-1252';
	}
}

/** Decode the bytes, without a byte order mark. */
export function decodeText(bytes: Uint8Array, encoding: Encoding): string {
	return new TextDecoder(encoding).decode(bytes);
}

/** The characters Windows-1252 gives the bytes 0x80–0x9F; the five it leaves out map to themselves. */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const byteOf = new Map([...CP1252].map((char, i) => [char, 0x80 + i]));
for (let byte = 0xa0; byte <= 0xff; byte++) byteOf.set(String.fromCharCode(byte), byte);
/** What a UTF-8 continuation byte (0x80–0xBF) looks like when read as Windows-1252. */
const TAIL = `[${CP1252}\u00a0-\u00bf]`;
const MOJIBAKE = new RegExp(
	`[\u00c2-\u00df]${TAIL}|[\u00e0-\u00ef]${TAIL}{2}|[\u00f0-\u00f4]${TAIL}{3}`,
	'g',
);

/**
 * Repair UTF-8 that was once read as Windows-1252: "CafÃ©" becomes "Café". Only sequences that are
 * valid UTF-8 change, so ordinary accented text is left alone. Text garbled twice is repaired twice.
 */
export function fixMojibake(text: string): string {
	let current = text;
	for (let round = 0; round < 3; round++) {
		const next = current.replace(MOJIBAKE, (garbled) => {
			const bytes = Uint8Array.from(garbled, (char) => byteOf.get(char)!);
			try {
				return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
			} catch {
				return garbled;
			}
		});
		if (next === current) break;
		current = next;
	}
	return current;
}
