/**
 * Pure helpers for File Send: connection codes, the invite format used when connecting without
 * relays, the message framing spoken over the data channel, and safety words.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// ---- Connection codes ------------------------------------------------------------------------

/**
 * 256 short, common words that are hard to confuse when read aloud or typed. A code is a number
 * and three words, e.g. "482-amber-falcon-river": about 34 bits, plenty for a code that is only
 * valid while both people are on the page (and the other side must still accept every file).
 */
export const WORDS = [
	'acorn',
	'actor',
	'agent',
	'alarm',
	'album',
	'alley',
	'amber',
	'angel',
	'anger',
	'apple',
	'apron',
	'arena',
	'arrow',
	'atlas',
	'attic',
	'award',
	'bacon',
	'badge',
	'baker',
	'bamboo',
	'banjo',
	'barn',
	'basil',
	'beach',
	'beard',
	'berry',
	'bison',
	'blade',
	'blank',
	'blaze',
	'bloom',
	'board',
	'bonus',
	'boots',
	'brain',
	'brass',
	'bread',
	'brick',
	'bride',
	'brook',
	'brush',
	'bucket',
	'buddy',
	'cabin',
	'cable',
	'cactus',
	'camel',
	'candy',
	'canoe',
	'cargo',
	'carpet',
	'castle',
	'cedar',
	'chalk',
	'chess',
	'chief',
	'chili',
	'cider',
	'circus',
	'clay',
	'cliff',
	'clock',
	'cloud',
	'clover',
	'coach',
	'cobra',
	'cocoa',
	'comet',
	'coral',
	'cotton',
	'couch',
	'crane',
	'crown',
	'curry',
	'daisy',
	'dance',
	'delta',
	'denim',
	'desert',
	'diary',
	'dingo',
	'disco',
	'dolphin',
	'donkey',
	'dragon',
	'drum',
	'eagle',
	'easel',
	'echo',
	'elbow',
	'elder',
	'ember',
	'empire',
	'engine',
	'fable',
	'fairy',
	'falcon',
	'feast',
	'fender',
	'ferry',
	'fiber',
	'field',
	'flame',
	'flute',
	'forest',
	'fossil',
	'frost',
	'fudge',
	'galaxy',
	'garden',
	'garlic',
	'gecko',
	'giant',
	'ginger',
	'glacier',
	'globe',
	'goose',
	'grape',
	'gravy',
	'guitar',
	'hammer',
	'harbor',
	'hazel',
	'helmet',
	'heron',
	'hippo',
	'honey',
	'hotel',
	'husky',
	'igloo',
	'index',
	'iris',
	'island',
	'ivory',
	'jacket',
	'jaguar',
	'jelly',
	'jewel',
	'jockey',
	'judge',
	'juice',
	'jungle',
	'kayak',
	'kettle',
	'kiwi',
	'koala',
	'ladder',
	'lagoon',
	'lemon',
	'lever',
	'lilac',
	'lime',
	'linen',
	'lizard',
	'llama',
	'lobster',
	'lotus',
	'magnet',
	'mango',
	'maple',
	'marble',
	'meadow',
	'melon',
	'mesa',
	'meteor',
	'mint',
	'mirror',
	'mocha',
	'monkey',
	'moose',
	'mosaic',
	'motor',
	'muffin',
	'museum',
	'nectar',
	'needle',
	'noodle',
	'nugget',
	'oasis',
	'ocean',
	'olive',
	'onion',
	'opera',
	'orbit',
	'orchid',
	'otter',
	'oyster',
	'paddle',
	'panda',
	'paper',
	'parrot',
	'peach',
	'pebble',
	'pepper',
	'piano',
	'pickle',
	'pilot',
	'pirate',
	'pizza',
	'planet',
	'plum',
	'polar',
	'pony',
	'puzzle',
	'quartz',
	'quilt',
	'rabbit',
	'radar',
	'radio',
	'raven',
	'river',
	'robin',
	'rocket',
	'rodeo',
	'ruby',
	'saddle',
	'salmon',
	'sandal',
	'satin',
	'sauce',
	'scarf',
	'shadow',
	'shark',
	'shell',
	'silver',
	'sketch',
	'sloth',
	'snow',
	'sofa',
	'spider',
	'spoon',
	'squid',
	'stamp',
	'summit',
	'sunny',
	'syrup',
	'tango',
	'temple',
	'thunder',
	'tiger',
	'toast',
	'tomato',
	'torch',
	'tower',
	'tulip',
	'tundra',
	'turtle',
	'velvet',
	'violet',
	'walnut',
	'whale',
	'willow',
	'window',
	'wizard',
	'yogurt',
	'zebra',
];

const WORD_SET = new Set(WORDS);
export const CODE_WORDS = 3;

/** A fresh code such as "482-amber-falcon-river". `random` fills bytes (crypto.getRandomValues). */
export function makeCode(
	random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b),
): string {
	const bytes = random(new Uint8Array(CODE_WORDS + 2));
	const number = 2 + (((bytes[0]! << 8) | bytes[1]!) % 998);
	const words = Array.from(bytes.subarray(2), (b) => WORDS[b % WORDS.length]!);
	return [number, ...words].join('-');
}

/**
 * Read a code as typed, spoken or pasted: case, spaces, extra dashes and a whole
 * `…/file-send#join=CODE` link are all fine. Throws a readable error otherwise.
 */
export function parseCode(input: string): string {
	let text = input.trim();
	const link = /[#&?]join=([^&#\s]+)/.exec(text);
	if (link) text = decodeURIComponent(link[1]!);
	const parts = text
		.toLowerCase()
		.split(/[\s\-_.,]+/)
		.filter(Boolean);
	if (!parts.length) throw new Error('Enter the code shown on the other device.');
	const [number, ...words] = parts;
	if (!/^\d+$/.test(number!) || Number(number) > 999)
		throw new Error('A code starts with a number, like 482-amber-falcon-river.');
	if (words.length !== CODE_WORDS) {
		throw new Error(`A code has a number and ${CODE_WORDS} words, like 482-amber-falcon-river.`);
	}
	const unknown = words.find((w) => !WORD_SET.has(w));
	if (unknown) throw new Error(`“${unknown}” isn’t one of the code words. Check the spelling.`);
	return [String(Number(number)), ...words].join('-');
}

// ---- Invites: connecting with no relay -------------------------------------------------------

export const INVITE_PREFIX = 'TS1.';

export interface Invite {
	type: 'offer' | 'answer';
	sdp: string;
}

/** SDP lines a data-channel-only connection does not need; dropping them keeps QR codes small. */
const DROP_LINE = /^a=(extmap-allow-mixed|msid-semantic:.*)$/;

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
	const out = new Blob([bytes as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>);
	return new Uint8Array(await new Response(out).arrayBuffer());
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
	const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Pack a session description into short text: "TS1." + deflated, base64url JSON. */
export async function packInvite(invite: Invite): Promise<string> {
	const sdp = invite.sdp
		.split(/\r?\n/)
		.filter((line) => line && !DROP_LINE.test(line))
		.join('\n');
	const json = JSON.stringify({ t: invite.type === 'offer' ? 'o' : 'a', s: sdp });
	const packed = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'));
	return INVITE_PREFIX + toBase64Url(packed);
}

/** Read an invite or reply, alone or inside a link (`#invite=…`) or surrounding text. */
export async function unpackInvite(input: string): Promise<Invite> {
	const match = /TS1\.([A-Za-z0-9_-]+)/.exec(input);
	if (!match) {
		throw new Error(
			'That isn’t an invite or reply from File Send. Copy the whole text, which starts with “TS1.”.',
		);
	}
	let data: { t?: unknown; s?: unknown };
	try {
		const bytes = await pipe(fromBase64Url(match[1]!), new DecompressionStream('deflate-raw'));
		data = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new Error('That invite is incomplete or damaged. Copy it again, all of it.');
	}
	if ((data.t !== 'o' && data.t !== 'a') || typeof data.s !== 'string' || !data.s.startsWith('v=0')) {
		throw new Error('That invite is incomplete or damaged. Copy it again, all of it.');
	}
	return { type: data.t === 'o' ? 'offer' : 'answer', sdp: data.s.split('\n').join('\r\n') + '\r\n' };
}

// ---- Safety words ----------------------------------------------------------------------------

/** The DTLS certificate fingerprints in an SDP (both devices see the same pair). */
export function sdpFingerprints(sdp: string): string[] {
	return [...sdp.matchAll(/^a=fingerprint:\S+ ([0-9A-Fa-f:]+)/gm)].map((m) => m[1]!.toUpperCase());
}

/**
 * Three words derived from both ends' certificate fingerprints. Both screens show the same words
 * only when nobody sits in the middle of the connection.
 */
export function safetyWords(local: string[], remote: string[]): string[] {
	const all = [...new Set([...local, ...remote])].sort();
	if (all.length < 2) return [];
	const digest = sha256(new TextEncoder().encode(all.join('|')));
	return Array.from(digest.subarray(0, 3), (b) => WORDS[b % WORDS.length]!);
}

// ---- Messages over the data channel ----------------------------------------------------------

export interface FileInfo {
	name: string;
	size: number;
	type: string;
}

export type Control =
	| { t: 'hello'; name: string }
	| { t: 'offer'; id: string; files: FileInfo[] }
	| { t: 'text'; id: string; text: string }
	| { t: 'reply'; id: string; ok: boolean }
	| { t: 'file'; id: string; index: number }
	| { t: 'end'; id: string; index: number; sha256: string }
	| { t: 'cancel'; id: string };

export type Frame = { kind: 'control'; message: Control } | { kind: 'chunk'; data: Uint8Array };

const CONTROL = 0;
const CHUNK = 1;
export const MAX_TEXT = 1_000_000;
export const MAX_FILES = 10_000;

export function encodeControl(message: Control): Uint8Array {
	const json = new TextEncoder().encode(JSON.stringify(message));
	const frame = new Uint8Array(json.length + 1);
	frame[0] = CONTROL;
	frame.set(json, 1);
	return frame;
}

export function encodeChunk(data: Uint8Array): Uint8Array {
	const frame = new Uint8Array(data.length + 1);
	frame[0] = CHUNK;
	frame.set(data, 1);
	return frame;
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
const isIndex = (v: unknown): v is number =>
	Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < MAX_FILES;

/**
 * Make a file name from the other device safe to save: no folders, control characters or
 * reserved Windows names, and not too long.
 */
export function safeFileName(name: string): string {
	let clean = name
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.split(/[\\/]/)
		.pop()!
		.replace(/[<>:"|?*]/g, '_')
		.trim()
		.replace(/^\.+/, '')
		.replace(/[. ]+$/, '');
	if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = `_${clean}`;
	if (clean.length > 200) {
		const dot = clean.lastIndexOf('.');
		const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : '';
		clean = clean.slice(0, 200 - ext.length) + ext;
	}
	return clean || 'file';
}

/** Parse a frame from the other device. It is untrusted: anything malformed returns null. */
export function decodeFrame(frame: Uint8Array): Frame | null {
	if (!frame.length) return null;
	if (frame[0] === CHUNK) return { kind: 'chunk', data: frame.subarray(1) };
	if (frame[0] !== CONTROL) return null;
	let m: Record<string, unknown>;
	try {
		m = JSON.parse(new TextDecoder().decode(frame.subarray(1)));
	} catch {
		return null;
	}
	if (!m || typeof m !== 'object') return null;
	const control = ((): Control | null => {
		switch (m.t) {
			case 'hello':
				return typeof m.name === 'string' ? { t: 'hello', name: m.name.slice(0, 80) } : null;
			case 'offer': {
				if (!isId(m.id) || !Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES)
					return null;
				const files: FileInfo[] = [];
				for (const f of m.files as Record<string, unknown>[]) {
					if (!f || typeof f.name !== 'string' || !Number.isSafeInteger(f.size) || (f.size as number) < 0) {
						return null;
					}
					files.push({
						name: safeFileName(f.name),
						size: f.size as number,
						type: typeof f.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(f.type) ? f.type : '',
					});
				}
				return { t: 'offer', id: m.id, files };
			}
			case 'text':
				return isId(m.id) && typeof m.text === 'string' && m.text.length <= MAX_TEXT
					? { t: 'text', id: m.id, text: m.text }
					: null;
			case 'reply':
				return isId(m.id) && typeof m.ok === 'boolean' ? { t: 'reply', id: m.id, ok: m.ok } : null;
			case 'file':
				return isId(m.id) && isIndex(m.index) ? { t: 'file', id: m.id, index: m.index } : null;
			case 'end':
				return isId(m.id) &&
					isIndex(m.index) &&
					typeof m.sha256 === 'string' &&
					/^[0-9a-f]{64}$/.test(m.sha256)
					? { t: 'end', id: m.id, index: m.index, sha256: m.sha256 }
					: null;
			case 'cancel':
				return isId(m.id) ? { t: 'cancel', id: m.id } : null;
			default:
				return null;
		}
	})();
	return control ? { kind: 'control', message: control } : null;
}

/** A SHA-256 that is fed chunk by chunk as a file streams. */
export function streamingHash(): { update(data: Uint8Array): void; hex(): string } {
	const hash = sha256.create();
	return {
		update: (data) => void hash.update(data),
		hex: () => bytesToHex(hash.digest()),
	};
}

// ---- Display ---------------------------------------------------------------------------------

/** "Chrome on macOS" from a user-agent string, for telling the other person which device joined. */
export function deviceName(ua: string): string {
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /OPR\//.test(ua)
			? 'Opera'
			: /Firefox\//.test(ua)
				? 'Firefox'
				: /Chrome\//.test(ua)
					? 'Chrome'
					: /Safari\//.test(ua)
						? 'Safari'
						: 'Browser';
	const os = /iPhone/.test(ua)
		? 'iPhone'
		: /iPad/.test(ua)
			? 'iPad'
			: /Android/.test(ua)
				? 'Android'
				: /CrOS/.test(ua)
					? 'ChromeOS'
					: /Mac OS X|Macintosh/.test(ua)
						? 'macOS'
						: /Windows/.test(ua)
							? 'Windows'
							: /Linux/.test(ua)
								? 'Linux'
								: '';
	return os ? `${browser} on ${os}` : browser;
}

/** "12.4 MB/s · 8 s left" for a transfer in progress. */
export function rateText(bytesDone: number, total: number, seconds: number): string {
	if (seconds <= 0.25 || bytesDone <= 0) return '';
	const rate = bytesDone / seconds;
	const left = Math.max(0, (total - bytesDone) / rate);
	const unit = ['B', 'KB', 'MB', 'GB'];
	let r = rate;
	let i = 0;
	while (r >= 1000 && i < unit.length - 1) {
		r /= 1000;
		i++;
	}
	const speed = `${r >= 100 || i === 0 ? Math.round(r) : r.toFixed(1)} ${unit[i]}/s`;
	const eta =
		left < 1
			? 'almost done'
			: left < 90
				? `${Math.ceil(left)} s left`
				: left < 5400
					? `${Math.round(left / 60)} min left`
					: `${(left / 3600).toFixed(1)} h left`;
	return `${speed} · ${eta}`;
}

/** How the two devices are connected, from the selected ICE candidate pair's types. */
export function routeText(local?: string, remote?: string): string {
	if (local === 'relay' || remote === 'relay') return 'through a relay server';
	if (local === 'host' && remote === 'host') return 'directly, on the same network';
	if (local || remote) return 'directly, over the internet';
	return '';
}
