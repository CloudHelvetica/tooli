/** Encode text as Base64 (UTF-8 safe). `urlSafe` uses the RFC 4648 §5 alphabet without padding. */
export function encodeBase64(text: string, urlSafe = false): string {
	const bytes = new TextEncoder().encode(text);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	const encoded = btoa(binary);
	return urlSafe ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded;
}

/** Decode standard or URL-safe Base64 to text. Whitespace and missing padding are tolerated. */
export function decodeBase64(input: string): string {
	const cleaned = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
		throw new Error('Input contains characters that are not valid Base64.');
	}
	const unpadded = cleaned.replace(/=+$/, '');
	if (unpadded.length % 4 === 1) throw new Error('Base64 input has an invalid length.');
	const binary = atob(unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '='));
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new Error('Decoded bytes are not valid UTF-8 text.');
	}
}
