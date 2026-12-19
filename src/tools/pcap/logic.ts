/**
 * The packet viewer's pure helpers: hex dumps, Wireshark's colours, decoding what the dissector
 * hands back. No DOM, no WebAssembly.
 */

/** A protocol tree node, as plain data. */
export interface TreeNode {
	label: string;
	filter: string;
	/** Byte range in the data source, or length 0 when the node covers no bytes. */
	start: number;
	length: number;
	source: number;
	children: TreeNode[];
}

/** Base64 to bytes. */
export function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** A 24-bit colour from the dissector as CSS: 0xffeedd → "#ffeedd". */
export const cssColor = (value: number) => `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;

export interface HexLine {
	offset: string;
	/** One entry per byte: its two hex digits and the character shown for it. */
	bytes: { index: number; hex: string; char: string }[];
}

/** Bytes as hex dump lines of 16. */
export function hexLines(bytes: Uint8Array): HexLine[] {
	const lines: HexLine[] = [];
	for (let start = 0; start < bytes.length; start += 16) {
		const row: HexLine['bytes'] = [];
		for (let i = start; i < Math.min(start + 16, bytes.length); i++) {
			const b = bytes[i];
			row.push({
				index: i,
				hex: b.toString(16).padStart(2, '0'),
				char: b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.',
			});
		}
		lines.push({ offset: start.toString(16).padStart(4, '0'), bytes: row });
	}
	return lines;
}

/** Text of a stream's payload for "Follow stream": printable ASCII and UTF-8 kept, other bytes as dots. */
export function payloadText(bytes: Uint8Array): string {
	const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
	return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/g, '.');
}

/** A capture's duration in words. */
export function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
	if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
	if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
	const m = Math.floor(seconds / 60);
	const s = Math.round(seconds % 60);
	if (m < 60) return `${m} min ${s} s`;
	return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Filters that are a single field or protocol name — what a click on a tree node suggests. */
export function nodeFilter(node: Pick<TreeNode, 'filter'>): string | undefined {
	return node.filter.trim() || undefined;
}

/** Combines the current display filter with another with "and", bracketing as needed. */
export function andFilter(current: string, extra: string): string {
	const a = current.trim();
	const b = extra.trim();
	if (!a) return b;
	if (!b) return a;
	const wrap = (f: string) => (/\|\||\bor\b/.test(f) ? `(${f})` : f);
	return `${wrap(a)} && ${wrap(b)}`;
}

/** Common capture file extensions, for the file picker. */
export const CAPTURE_TYPES = [
	'.pcap',
	'.pcapng',
	'.cap',
	'.dmp',
	'.erf',
	'.snoop',
	'.trc',
	'.enc',
	'.5vw',
	'.ntar',
	'.log',
];
