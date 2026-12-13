/**
 * The library API: thin, typed wrappers around Tooli's own logic modules
 * (`../../src/tools/*\/logic.ts` and `../../src/lib/*`), which stay the single
 * source of truth. Every function returns plain JSON-serialisable data and
 * throws an Error with a readable message on bad input. Node only: the file
 * helpers read and write local paths, nothing touches the network.
 */
import cronstrue from 'cronstrue';
import { closeSync, openSync, readSync, realpathSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { stripMetadata } from '~/lib/image-metadata';
import { decodeBase64, encodeBase64 } from '~/tools/base64/logic';
import { CASES } from '~/tools/case-convert/logic';
import {
	parseColor,
	toHex,
	toHslString,
	toOklchString,
	toRgbString,
	wcag,
	WHITE,
	BLACK,
} from '~/tools/color/logic';
import { expandMacro, nextRuns } from '~/tools/cron/logic';
import { csvToJson, jsonToCsv } from '~/tools/csv-json/logic';
import { detect, SAMPLE_BYTES } from '~/tools/file-type/logic';
import { ALGORITHMS, digestAll, matchDigest } from '~/tools/hash/logic';
import { searchStatuses, statusClass, CLASSES } from '~/tools/http-status/logic';
import { jsonToXml, xmlToJson } from '~/tools/json-xml/logic';
import { formatJson, jsonStats, parseJson } from '~/tools/json/logic';
import { decodeJwt, summarizeJwt } from '~/tools/jwt/logic';
import { verifyJwt } from '~/tools/jwt/verify';
import { convertBase, parseNumber } from '~/tools/number-base/logic';
import { entropyBits, generatePassword, strengthLabel } from '~/tools/password/logic';
import { cleanPdf, FIELDS, readMetadata } from '~/tools/pdf-metadata/logic';
import { matrixToSvg, qrMatrix } from '~/tools/qr-code/logic';
import { findMatches, MAX_MATCHES, replaceMatches } from '~/tools/regex/logic';
import { convert as escapeConvert, type Mode as EscapeMode } from '~/tools/string-escape/logic';
import {
	describe as describeSubnet,
	parseInput as parseSubnet,
	split as splitSubnet,
} from '~/tools/subnet/logic';
import { textStats as countText, topWords } from '~/tools/text-stats/logic';
import { describeDetected, formatAll, parseInput as parseTimestamp } from '~/tools/timestamp/logic';
import { decodeUrl, encodeUrl } from '~/tools/url-encode/logic';
import { parseUrl as parseUrlParts } from '~/tools/url-parser/logic';
import { generateIds as makeIds } from '~/tools/uuid/logic';
import { jsonToYaml, yamlToJson } from '~/tools/yaml-json/logic';

// Public types are declared here rather than re-exported from the site's modules, so the
// package's type declarations stand alone.
export type Encoding = 'hex' | 'base64';
export type Indent = '2' | '4' | 'tab' | 'min';
export type IdType = 'uuid-v4' | 'uuid-v7' | 'ulid' | 'nanoid';
export type EccLevel = 'L' | 'M' | 'Q' | 'H';
export type Field = 'Title' | 'Author' | 'Subject' | 'Keywords' | 'Creator' | 'Producer';
export interface Finding {
	label: string;
	value: string;
	/** Personal or identifying: location, serial numbers, names, hidden thumbnails. */
	sensitive?: boolean;
}

/** Largest file the file tools will read into memory. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
/** How long a regular expression may run before it is stopped (catastrophic backtracking). */
export const REGEX_TIMEOUT_MS = 2000;

// ---------------------------------------------------------------------------
// Hashing

export const HASH_ALGORITHMS: readonly string[] = ALGORITHMS.map((a) => a.id);

export interface HashInput {
	/** Text to hash, as UTF-8. Give exactly one of `text`, `base64` or `path`. */
	text?: string;
	/** Bytes to hash, Base64-encoded. */
	base64?: string;
	/** A local file to hash. */
	path?: string;
	/** Algorithm ids (see `HASH_ALGORITHMS`). Default: all. */
	algorithms?: string[];
	encoding?: Encoding;
	/** Compute HMACs with this key (UTF-8) instead of plain digests. */
	hmacKey?: string;
	/** A digest to compare against (hex or Base64); the result lists which algorithms match it. */
	expected?: string;
}

export interface HashResult {
	encoding: Encoding;
	hmac: boolean;
	/** Input size in bytes. */
	bytes: number;
	/** Algorithm id → digest. `null` when the algorithm has no HMAC mode. */
	digests: Record<string, string | null>;
	/** Present when `expected` was given: the algorithms whose digest equals it. */
	matches?: string[];
}

export function hash(input: HashInput): HashResult {
	const data = readInput(input, 'hash');
	const encoding = input.encoding ?? 'hex';
	const wanted = input.algorithms?.length ? input.algorithms.map((a) => a.toLowerCase()) : HASH_ALGORITHMS;
	const unknown = wanted.filter((id) => !HASH_ALGORITHMS.includes(id));
	if (unknown.length) {
		throw new Error(`Unknown algorithm "${unknown[0]}". Choose from: ${HASH_ALGORITHMS.join(', ')}.`);
	}
	const rows = digestAll(data, { encoding, hmacKey: input.hmacKey }).filter((row) => wanted.includes(row.id));
	const result: HashResult = {
		encoding,
		hmac: Boolean(input.hmacKey),
		bytes: data.length,
		digests: Object.fromEntries(rows.map((row) => [row.id, row.value])),
	};
	if (input.expected !== undefined) {
		const labels = matchDigest(input.expected, rows, encoding);
		result.matches = rows.filter((row) => labels.includes(row.label)).map((row) => row.id);
	}
	return result;
}

// ---------------------------------------------------------------------------
// Encoding and escaping

export const SCHEMES = [
	'base64',
	'base64url',
	'url-component',
	'url',
	'html',
	'json',
	'js',
	'xml',
	'csv',
	'sql',
	'regex',
] as const;
export type Scheme = (typeof SCHEMES)[number];

/**
 * Encode or decode text. `base64`/`base64url` work on UTF-8 text; `url-component` is
 * encodeURIComponent, `url` keeps URL structure (encodeURI); the rest escape text for
 * use inside that kind of string literal or document.
 */
export function transcode(text: string, scheme: Scheme, direction: 'encode' | 'decode'): string {
	const encode = direction === 'encode';
	switch (scheme) {
		case 'base64':
		case 'base64url':
			return encode ? encodeBase64(text, scheme === 'base64url') : decodeBase64(text);
		case 'url-component':
		case 'url':
			return encode
				? encodeUrl(text, scheme === 'url-component')
				: decodeUrl(text, scheme === 'url-component');
		default:
			if (!SCHEMES.includes(scheme)) throw new Error(`Unknown scheme "${String(scheme)}".`);
			return escapeConvert(text, scheme as EscapeMode, encode ? 'escape' : 'unescape');
	}
}

// ---------------------------------------------------------------------------
// JWT

export interface JwtResult {
	header: Record<string, unknown>;
	payload: Record<string, unknown>;
	signature: string;
	algorithm: string;
	/** Based on the time claims only. */
	status: 'valid' | 'expired' | 'not-yet-valid';
	statusText: string;
	issuedAt?: string;
	notBefore?: string;
	expires?: string;
	/** Always false: decoding does not check the signature. */
	signatureVerified: false;
}

export function jwtDecode(token: string, now: Date = new Date()): JwtResult {
	const jwt = decodeJwt(token);
	const summary = summarizeJwt(jwt, now.getTime() / 1000);
	const iso = (seconds?: number) => (seconds === undefined ? undefined : isoOrRaw(seconds * 1000));
	return {
		header: jwt.header,
		payload: jwt.payload,
		signature: jwt.signature,
		algorithm: summary.algorithm,
		status: summary.status,
		statusText: summary.statusText,
		issuedAt: iso(summary.issuedAt),
		notBefore: iso(summary.notBefore),
		expires: iso(summary.expires),
		signatureVerified: false,
	};
}

export interface JwtVerifyResult {
	/** `valid` only when the signature checks out with the given key. */
	signature: 'valid' | 'invalid' | 'unsupported' | 'error';
	message: string;
	warning?: string;
	/** The decoded token, including expiry status from its time claims. */
	token?: Omit<JwtResult, 'signatureVerified'>;
}

/**
 * Verify a JWT's signature with an HMAC secret, or a public key as PEM, certificate, JWK or JWKS.
 * Never trusts `alg: none`. Expiry is reported separately, from the time claims.
 */
export async function jwtVerify(
	token: string,
	key: string,
	encoding: 'utf8' | 'base64' = 'utf8',
	now: Date = new Date(),
): Promise<JwtVerifyResult> {
	const result = await verifyJwt(token, key, encoding);
	let decoded: JwtResult | undefined;
	try {
		decoded = jwtDecode(token, now);
	} catch {
		// verifyJwt has already explained what is wrong with the token.
	}
	const { signatureVerified: _, ...rest } = decoded ?? ({} as JwtResult);
	return {
		signature: result.status,
		message: result.message,
		...(result.warning ? { warning: result.warning } : {}),
		...(decoded ? { token: rest } : {}),
	};
}

// ---------------------------------------------------------------------------
// Generators

export const ID_TYPES: readonly IdType[] = ['uuid-v4', 'uuid-v7', 'ulid', 'nanoid'];

export interface IdOptions {
	type: IdType;
	count?: number;
	uppercase?: boolean;
	noHyphens?: boolean;
}

/** Cryptographically random ids. UUID v7 and ULID batches are strictly increasing. */
export function generateIds(options: IdOptions): string[] {
	return makeIds({
		type: options.type,
		count: options.count ?? 1,
		uppercase: options.uppercase,
		noHyphens: options.noHyphens,
	});
}

export interface PasswordInput {
	length?: number;
	count?: number;
	lowercase?: boolean;
	uppercase?: boolean;
	digits?: boolean;
	symbols?: boolean;
	excludeLookalikes?: boolean;
}

export interface PasswordResult {
	passwords: string[];
	entropyBits: number;
	strength: string;
}

/** Passwords from `crypto.getRandomValues`, with at least one character of every selected class. */
export function generatePasswords(input: PasswordInput = {}): PasswordResult {
	const options = {
		length: input.length ?? 20,
		lowercase: input.lowercase ?? true,
		uppercase: input.uppercase ?? true,
		digits: input.digits ?? true,
		symbols: input.symbols ?? true,
		excludeLookalikes: input.excludeLookalikes ?? false,
	};
	const count = input.count ?? 1;
	if (!Number.isInteger(count) || count < 1 || count > 100)
		throw new Error('Count must be a whole number between 1 and 100.');
	const passwords = Array.from({ length: count }, () => generatePassword(options));
	const bits = entropyBits(options);
	return { passwords, entropyBits: Math.round(bits * 10) / 10, strength: strengthLabel(bits) };
}

// ---------------------------------------------------------------------------
// Cron

export interface CronResult {
	/** The expression with `@daily`-style shortcuts expanded. */
	expression: string;
	description: string;
	timeZone: string;
	/** Upcoming runs as ISO 8601 UTC timestamps. */
	nextRuns: string[];
}

export function cron(
	expression: string,
	options: { count?: number; from?: string; utc?: boolean } = {},
): CronResult {
	const count = options.count ?? 5;
	if (!Number.isInteger(count) || count < 1 || count > 100)
		throw new Error('Count must be a whole number between 1 and 100.');
	const from = options.from ? new Date(options.from) : new Date();
	if (Number.isNaN(from.getTime())) throw new Error(`"${options.from}" is not a valid date.`);
	const utc = options.utc ?? true;
	const runs = nextRuns(expression, from, count, { utc });
	return {
		expression: expandMacro(expression),
		description: cronstrue.toString(expandMacro(expression), { use24HourTimeFormat: true }),
		timeZone: utc ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone,
		nextRuns: runs.map((date) => date.toISOString()),
	};
}

// ---------------------------------------------------------------------------
// Subnets

export interface SubnetResult {
	cidr: string;
	details: Record<string, string>;
	binary: Record<string, string>;
	split?: {
		prefix: number;
		count: number;
		shown: number;
		subnets: { cidr: string; range: string; broadcast: string }[];
	};
}

/** IPv4 subnet maths for `address/prefix` (or an address plus a dotted mask), optionally split. */
export function subnet(address: string, options: { mask?: string; splitPrefix?: number } = {}): SubnetResult {
	const details = describeSubnet(address, options.mask ?? '');
	const result: SubnetResult = {
		cidr: details.rows[0]!.value,
		details: Object.fromEntries(details.rows.map((row) => [row.label, row.value])),
		binary: Object.fromEntries(details.binary.map((row) => [row.label, `${row.bits[0]}|${row.bits[1]}`])),
	};
	if (options.splitPrefix !== undefined) {
		const { prefix } = parseSubnet(address, options.mask ?? '');
		const { count, rows } = splitSubnet(details.subnet.network, prefix, options.splitPrefix);
		result.split = { prefix: options.splitPrefix, count, shown: rows.length, subnets: rows };
	}
	return result;
}

// ---------------------------------------------------------------------------
// Regular expressions

export interface RegexInput {
	pattern: string;
	flags?: string;
	text: string;
	/** Also return the text with matches replaced ($1, $<name>, $& …). */
	replacement?: string;
	limit?: number;
}

export interface RegexResult {
	count: number;
	truncated: boolean;
	matches: {
		index: number;
		end: number;
		value: string;
		groups: (string | null)[];
		named: Record<string, string | null>;
	}[];
	replaced?: string;
}

/**
 * Run a JavaScript regular expression the way a browser would. Runs under a time limit so a
 * catastrophically backtracking pattern fails with an error instead of hanging the process.
 */
export function regex(input: RegexInput): RegexResult {
	const flags = input.flags ?? 'g';
	const limit = input.limit ?? MAX_MATCHES;
	const run = <T>(fn: () => T): T => {
		try {
			return runInNewContext('fn()', { fn }, { timeout: REGEX_TIMEOUT_MS }) as T;
		} catch (err) {
			// The timeout error comes from the sandbox's realm, so check its code, not `instanceof`.
			if ((err as { code?: string } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
				throw new Error(
					`The pattern ran for over ${REGEX_TIMEOUT_MS / 1000} s and was stopped. It probably backtracks catastrophically, e.g. nested quantifiers like (a+)+.`,
				);
			}
			throw err;
		}
	};
	const { matches, truncated } = run(() => findMatches(input.pattern, flags, input.text, limit));
	const result: RegexResult = {
		count: matches.length,
		truncated,
		matches: matches.map((m) => ({
			index: m.index,
			end: m.end,
			value: m.value,
			groups: m.groups.map((g) => g ?? null),
			named: Object.fromEntries(Object.entries(m.named).map(([k, v]) => [k, v ?? null])),
		})),
	};
	if (input.replacement !== undefined) {
		const replacement = input.replacement;
		result.replaced = run(() => replaceMatches(input.pattern, flags, input.text, replacement));
	}
	return result;
}

// ---------------------------------------------------------------------------
// JSON and data formats

export interface JsonFormatResult {
	output: string;
	bytes: number;
	keys: number;
	depth: number;
}

/** Validate and re-indent JSON. Errors name the line and column. */
export function formatJsonText(
	json: string,
	options: { indent?: Indent; sortKeys?: boolean } = {},
): JsonFormatResult {
	parseJson(json);
	const output = formatJson(json, options);
	return { output, ...jsonStats(json) };
}

export const DATA_FORMATS = ['json', 'yaml', 'xml', 'csv'] as const;
export type DataFormat = (typeof DATA_FORMATS)[number];

export interface ConvertOptions {
	indent?: number;
	/** CSV field separator, one character. Default ",". */
	delimiter?: string;
	/** CSV has (or should get) a header row. Default true. */
	header?: boolean;
}

/**
 * Convert between JSON, YAML, XML and CSV (via JSON). XML attributes use an `@_` prefix and
 * text nodes `#text`; CSV becomes an array of objects keyed by the header row.
 */
export function convertData(
	input: string,
	from: DataFormat,
	to: DataFormat,
	options: ConvertOptions = {},
): string {
	for (const format of [from, to]) {
		if (!DATA_FORMATS.includes(format)) throw new Error(`Unknown format "${String(format)}".`);
	}
	const indent = options.indent ?? 2;
	const csv = { delimiter: options.delimiter ?? ',', header: options.header ?? true, indent };
	let json: string;
	switch (from) {
		case 'json':
			json = input;
			parseJson(json);
			break;
		case 'yaml':
			json = yamlToJson(input, indent);
			break;
		case 'xml':
			json = xmlToJson(input, indent);
			break;
		case 'csv':
			json = csvToJson(input, csv);
			break;
	}
	switch (to) {
		case 'json':
			return from === 'json' ? formatJson(json, { indent: indent === 4 ? '4' : '2' }) : json;
		case 'yaml':
			return jsonToYaml(json, indent);
		case 'xml':
			return jsonToXml(json, indent);
		case 'csv':
			return jsonToCsv(json, csv);
	}
}

// ---------------------------------------------------------------------------
// Time and numbers

export interface TimestampResult {
	detected: string;
	unixSeconds: string;
	unixMilliseconds: string;
	iso: string;
	utc: string;
	local: string;
	timeZone: string;
	relative: string;
	week: string;
}

/** Read a Unix timestamp (s, ms, µs or ns, detected by size) or a date string. */
export function timestamp(input: string, options: { timeZone?: string; now?: Date } = {}): TimestampResult {
	const parsed = parseTimestamp(input);
	const timeZone = options.timeZone ?? 'UTC';
	try {
		new Intl.DateTimeFormat('en', { timeZone });
	} catch {
		throw new Error(`"${timeZone}" is not a known time zone. Use an IANA name such as Europe/Zurich.`);
	}
	const formats = formatAll(parsed.ms, (options.now ?? new Date()).getTime(), { locale: 'en-US', timeZone });
	return {
		detected: describeDetected(parsed.detected),
		unixSeconds: formats.seconds,
		unixMilliseconds: formats.millis,
		iso: formats.iso,
		utc: formats.utc,
		local: formats.local,
		timeZone,
		relative: formats.relative,
		week: formats.week,
	};
}

/** Convert an integer of any size between bases 2–36. Returns base → digits. */
export function numberBase(
	value: string,
	from: number,
	to: number[] = [2, 8, 10, 16],
): Record<string, string> {
	if (parseNumber(value, from) === null) throw new Error('Enter a number to convert.');
	return Object.fromEntries(to.map((base) => [String(base), convertBase(value, from, base)]));
}

// ---------------------------------------------------------------------------
// Text

export const CASE_IDS: readonly string[] = CASES.map((c) => c.id);

/** Every case style, or just one when `only` is given. */
export function convertCase(text: string, only?: string): Record<string, string> {
	const cases = only ? CASES.filter((c) => c.id === only) : CASES;
	if (only && cases.length === 0)
		throw new Error(`Unknown case "${only}". Choose from: ${CASE_IDS.join(', ')}.`);
	return Object.fromEntries(cases.map((c) => [c.id, c.convert(text)]));
}

export interface TextStatsResult {
	characters: number;
	charactersNoSpaces: number;
	words: number;
	sentences: number;
	paragraphs: number;
	lines: number;
	bytes: number;
	readingSeconds: number;
	topWords: { word: string; count: number }[];
}

/** Counts by grapheme (an emoji is one character), locale-aware word and sentence counts. */
export function textStats(text: string): TextStatsResult {
	return { ...countText(text), topWords: topWords(text, 10) };
}

// ---------------------------------------------------------------------------
// Colours, HTTP, URLs, QR codes

export interface ColorResult {
	hex: string;
	rgb: string;
	hsl: string;
	oklch: string;
	contrast: Record<string, { ratio: number; aa: boolean; aaLarge: boolean; aaa: boolean }>;
}

/** Convert a CSS colour and report WCAG contrast against white, black and `against`. */
export function color(input: string, against?: string): ColorResult {
	const value = parseColor(input);
	const contrast: ColorResult['contrast'] = {};
	const add = (name: string, other: typeof value) => {
		const result = wcag(value, other);
		contrast[name] = { ...result, ratio: Math.round(result.ratio * 100) / 100 };
	};
	add('white', WHITE);
	add('black', BLACK);
	if (against) add(against, parseColor(against));
	return {
		hex: toHex(value),
		rgb: toRgbString(value),
		hsl: toHslString(value),
		oklch: toOklchString(value),
		contrast,
	};
}

export interface HttpStatusResult {
	code: number;
	name: string;
	description: string;
	class: string;
}

/** Look up HTTP status codes by code ("404", "5xx") or words ("too many"). */
export function httpStatus(query: string): HttpStatusResult[] {
	return searchStatuses(query).map((s) => ({
		...s,
		class: `${statusClass(s.code)} ${CLASSES[statusClass(s.code)]}`,
	}));
}

export interface UrlResult {
	href: string;
	schemeAssumed: boolean;
	parts: Record<string, string>;
	pathSegments: string[];
	query: { key: string; value: string }[];
}

/** Break a URL into its parts with every query parameter decoded. */
export function parseUrl(url: string): UrlResult {
	const parsed = parseUrlParts(url);
	return {
		href: parsed.href,
		schemeAssumed: parsed.assumed,
		parts: Object.fromEntries(parsed.parts.filter((p) => p.value !== '').map((p) => [p.label, p.value])),
		pathSegments: parsed.segments.map((s) => s.text),
		query: parsed.params.map((p) => ({ key: p.key, value: p.value })),
	};
}

export interface QrResult {
	version: number;
	modules: number;
	svg: string;
	/** Where the SVG was written, when `outputPath` was given. */
	path?: string;
}

/** A QR code as a standalone SVG; written to `outputPath` (never overwriting) when given. */
export function qrCode(
	text: string,
	options: { ecc?: EccLevel; border?: number; outputPath?: string } = {},
): QrResult {
	const matrix = qrMatrix(text, options.ecc ?? 'M', options.border ?? 2);
	const svg = matrixToSvg(matrix);
	const result: QrResult = { version: matrix.version, modules: matrix.size, svg };
	if (options.outputPath) result.path = writeNew(options.outputPath, svg);
	return result;
}

// ---------------------------------------------------------------------------
// Files

export interface FileTypeResult {
	/** null when the bytes match no known signature. */
	type: { name: string; mime: string; extensions: string[]; category: string; notes?: string[] } | null;
	extension: string;
	extensionMatches: boolean | null;
	warning?: { level: 'danger' | 'info'; message: string };
	path?: string;
}

/** Identify a file by its leading bytes (magic numbers), and flag a name that doesn't match. */
export function detectFileType(input: { path?: string; base64?: string; name?: string }): FileTypeResult {
	if (Boolean(input.path) === Boolean(input.base64)) throw new Error('Give either path or base64.');
	let bytes: Uint8Array;
	let name = input.name ?? '';
	let path: string | undefined;
	if (input.path) {
		path = resolve(input.path);
		bytes = readHead(path, SAMPLE_BYTES);
		name ||= basename(path);
	} else {
		bytes = fromBase64(input.base64!).subarray(0, SAMPLE_BYTES);
	}
	const detection = detect(bytes, name);
	return {
		type: detection.type && {
			name: detection.type.name,
			mime: detection.type.mime,
			extensions: detection.type.extensions,
			category: detection.type.category,
			...(detection.type.notes ? { notes: detection.type.notes } : {}),
		},
		extension: detection.extension,
		extensionMatches: detection.extensionMatches,
		...(detection.warning ? { warning: detection.warning } : {}),
		...(path ? { path } : {}),
	};
}

export interface ImageMetadataResult {
	path: string;
	format: string;
	/** Metadata blocks present, with sizes, e.g. "EXIF · 12.3 KB". */
	blocks: string[];
	findings: Finding[];
	location?: { latitude: number; longitude: number };
	orientation: number;
}

/** Read the metadata in a JPEG, PNG or WebP without changing anything. */
export function inspectImageMetadata(path: string): ImageMetadataResult {
	const source = resolve(path);
	const result = stripMetadata(readFile(source), { keepOrientation: false, keepColorProfile: false });
	return {
		path: source,
		format: result.format,
		blocks: result.removed,
		findings: result.findings,
		...(result.location ? { location: result.location } : {}),
		orientation: result.orientation,
	};
}

export interface StripImageResult {
	input: string;
	output: string;
	format: string;
	bytesBefore: number;
	bytesAfter: number;
	removed: string[];
	kept: string[];
	findings: Finding[];
	location?: { latitude: number; longitude: number };
}

/**
 * Write a copy of a JPEG, PNG or WebP without EXIF, GPS, XMP, IPTC, comments or text chunks,
 * byte for byte otherwise (no re-encoding). Never overwrites: the output must not exist.
 */
export function stripImageMetadata(
	path: string,
	options: { outputPath?: string; keepOrientation?: boolean; keepColorProfile?: boolean } = {},
): StripImageResult {
	const source = resolve(path);
	const bytes = readFile(source);
	const result = stripMetadata(bytes, {
		keepOrientation: options.keepOrientation ?? true,
		keepColorProfile: options.keepColorProfile ?? true,
	});
	const output = writeNew(options.outputPath ?? siblingPath(source, '-clean'), result.bytes, source);
	return {
		input: source,
		output,
		format: result.format,
		bytesBefore: bytes.length,
		bytesAfter: result.bytes.length,
		removed: result.removed,
		kept: result.kept,
		findings: result.findings,
		...(result.location ? { location: result.location } : {}),
	};
}

export interface PdfMetadataResult {
	path: string;
	pages: number;
	fields: Record<string, string>;
	created: string;
	modified: string;
	otherKeys: string[];
	xmpStreams: number;
	pieceInfo: number;
	unreferencedObjects: number;
}

/** Read a PDF's document info, XMP and leftover objects from earlier edits. */
export async function pdfMetadata(path: string): Promise<PdfMetadataResult> {
	const source = resolve(path);
	const meta = await readMetadata(readFile(source));
	return {
		path: source,
		pages: meta.pageCount,
		fields: meta.fields,
		created: meta.created,
		modified: meta.modified,
		otherKeys: meta.otherKeys,
		xmpStreams: meta.xmp,
		pieceInfo: meta.pieceInfo,
		unreferencedObjects: meta.leftovers,
	};
}

export const PDF_FIELDS: readonly Field[] = FIELDS;

export interface CleanPdfResult {
	input: string;
	output: string;
	bytesBefore: number;
	bytesAfter: number;
	before: PdfMetadataResult;
	after: PdfMetadataResult;
}

/**
 * Write a copy of a PDF without its metadata: info fields (except those set in `fields`),
 * XMP streams, /PieceInfo and unreferenced leftovers. Never overwrites an existing file.
 */
export async function cleanPdfMetadata(
	path: string,
	options: { outputPath?: string; fields?: Partial<Record<Field, string>>; keepDates?: boolean } = {},
): Promise<CleanPdfResult> {
	const source = resolve(path);
	const bytes = readFile(source);
	for (const key of Object.keys(options.fields ?? {})) {
		if (!FIELDS.includes(key as Field))
			throw new Error(`Unknown field "${key}". Choose from: ${FIELDS.join(', ')}.`);
	}
	const before = await pdfMetadata(source);
	const cleaned = await cleanPdf(bytes, options.fields ?? {}, { keepDates: options.keepDates });
	const output = writeNew(options.outputPath ?? siblingPath(source, '-clean'), cleaned, source);
	const after = await pdfMetadata(output);
	return { input: source, output, bytesBefore: bytes.length, bytesAfter: cleaned.length, before, after };
}

// ---------------------------------------------------------------------------
// Helpers

function isoOrRaw(ms: number): string {
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? String(ms / 1000) : date.toISOString();
}

function fromBase64(text: string): Uint8Array {
	const cleaned = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) throw new Error('base64 is not valid Base64.');
	return new Uint8Array(Buffer.from(cleaned, 'base64'));
}

function readInput(input: { text?: string; base64?: string; path?: string }, what: string): Uint8Array {
	const given = [input.text, input.base64, input.path].filter((v) => v !== undefined).length;
	if (given !== 1) throw new Error(`Give exactly one of text, base64 or path to ${what}.`);
	if (input.text !== undefined) return new TextEncoder().encode(input.text);
	if (input.base64 !== undefined) return fromBase64(input.base64);
	return readFile(resolve(input.path!));
}

function checkFile(path: string): number {
	let stats;
	try {
		stats = statSync(path);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		throw new Error(code === 'ENOENT' ? `No such file: ${path}` : `Cannot read ${path} (${code}).`);
	}
	if (!stats.isFile()) throw new Error(`Not a file: ${path}`);
	if (stats.size > MAX_FILE_BYTES)
		throw new Error(`${path} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
	return stats.size;
}

function readFile(path: string): Uint8Array {
	checkFile(path);
	return new Uint8Array(readFileSync(path));
}

function readHead(path: string, length: number): Uint8Array {
	const size = checkFile(path);
	const buffer = new Uint8Array(Math.min(size, length));
	const fd = openSync(path, 'r');
	try {
		let read = 0;
		while (read < buffer.length) {
			const n = readSync(fd, buffer, read, buffer.length - read, read);
			if (n === 0) break;
			read += n;
		}
		return buffer.subarray(0, read);
	} finally {
		closeSync(fd);
	}
}

/** `photo.jpg` → `photo-clean.jpg` in the same folder. */
function siblingPath(path: string, suffix: string): string {
	const ext = extname(path);
	return join(dirname(path), `${basename(path, ext)}${suffix}${ext}`);
}

/** Write a file that must not exist yet (and is never the input). Returns its absolute path. */
function writeNew(path: string, data: string | Uint8Array, input?: string): string {
	const target = resolve(path);
	if (input && sameFile(target, input))
		throw new Error('The output path is the input file. Choose another path.');
	try {
		writeFileSync(target, data, { flag: 'wx' });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'EEXIST')
			throw new Error(`${target} already exists. Choose a new output path; files are never overwritten.`);
		if (code === 'ENOENT') throw new Error(`The folder ${dirname(target)} does not exist.`);
		throw new Error(`Cannot write ${target} (${code}).`);
	}
	return target;
}

function sameFile(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return resolve(a) === resolve(b);
	}
}
