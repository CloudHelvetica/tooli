/**
 * Encrypted PDFs with pdf-lib, which can neither read nor write them on its own: load a PDF
 * whether or not it is encrypted, decrypt it with a password, and save a document encrypted
 * with AES-256. The cryptography is in ./pdf-crypt.
 *
 * pdf-lib parses object streams (/Type /ObjStm) as it meets them, but in an encrypted file they
 * are encrypted, and the /Encrypt dictionary and /ID that hold the key usually come after them.
 * So this loads with pdf-lib's own parser, set aside each object stream instead of parsing it,
 * and reads them once the key is known: decrypted, in file order, so that later revisions still
 * replace earlier ones as pdf-lib would have it. Cross-reference streams are never encrypted.
 */
import {
	PDFArray,
	PDFBool,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFObjectStreamParser,
	PDFParser,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString,
	PDFWriter,
	PDFXRefStreamParser,
	type PDFContext,
	type PDFObject,
} from 'pdf-lib';
import {
	allowedPermissions,
	ALL_PERMISSIONS,
	authenticate,
	Cipher,
	createR6,
	describeCipher,
	randomBytes,
	securityParams,
	type Authenticated,
	type CryptMethod,
	type EncryptDict,
	type NewSecurity,
	type Permission,
	type RandomBytes,
	type SecurityParams,
} from './pdf-crypt';
import { INVALID_MESSAGE } from './pdf-pages';

export const WRONG_PASSWORD =
	'That password is wrong. Passwords are case-sensitive: check Caps Lock and try again.';

const name = (value: string) => PDFName.of(value);
const OBJECTS_PER_TICK = 100;
/** How many strings and streams to encrypt or decrypt at once. */
const BATCH = 64;

// ----- Strings -----

const HEX = /[0-9a-f]/i;

/** The bytes of a literal or hex string, read exactly as the file has them. */
export function stringBytes(value: PDFString | PDFHexString): Uint8Array {
	const raw = value.asString();
	if (value instanceof PDFHexString) {
		const digits = [...raw].filter((c) => HEX.test(c));
		if (digits.length % 2) digits.push('0');
		const out = new Uint8Array(digits.length / 2);
		for (let i = 0; i < out.length; i++) out[i] = parseInt(digits[2 * i]! + digits[2 * i + 1]!, 16);
		return out;
	}
	// pdf-lib keeps literal strings as written, escapes and all (one char per byte).
	const out: number[] = [];
	const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
	for (let i = 0; i < raw.length; i++) {
		const char = raw[i]!;
		if (char !== '\\') {
			out.push(raw.charCodeAt(i) & 255);
			continue;
		}
		const next = raw[++i];
		if (next === undefined) break;
		if (next in ESCAPES) out.push(ESCAPES[next]!);
		else if (next === '\r') {
			if (raw[i + 1] === '\n') i++; // a line continuation
		} else if (next === '\n') {
			// a line continuation
		} else if (next >= '0' && next <= '7') {
			let octal = next;
			while (octal.length < 3 && raw[i + 1]! >= '0' && raw[i + 1]! <= '7') octal += raw[++i];
			out.push(parseInt(octal, 8) & 255);
		} else out.push(raw.charCodeAt(i) & 255);
	}
	return new Uint8Array(out);
}

/** A string object for these bytes: a literal string for plain text, hex otherwise. */
export function stringObject(bytes: Uint8Array): PDFString | PDFHexString {
	if (bytes.every((b) => b >= 0x20 && b < 0x7f))
		return PDFString.of(new TextDecoder('latin1').decode(bytes).replace(/[\\()]/g, '\\$&'));
	return hex(bytes);
}

const hex = (bytes: Uint8Array) =>
	PDFHexString.of(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''));

// ----- Parsing with object streams set aside -----

interface ParserInternals {
	context: PDFContext;
	parseIndirectObjectHeader(): PDFRef;
	skipWhitespaceAndComments(): void;
	parseObject(): PDFObject;
	matchKeyword(keyword: number[]): boolean;
	parseIndirectObject(): Promise<PDFRef>;
	maybeRecoverRoot(): void;
}

interface Parsed {
	parser: ParserInternals;
	context: PDFContext;
	/** Object streams in file order, with when each was read. */
	objectStreams: { ref: PDFRef; stream: PDFRawStream; at: number }[];
	/** When each object outside object streams was read (the last time, for objects updated later). */
	readAt: Map<string, number>;
}

const ENDOBJ = [...'endobj'].map((c) => c.charCodeAt(0));

async function parse(bytes: Uint8Array): Promise<Parsed> {
	const parser = PDFParser.forBytesWithOptions(bytes, OBJECTS_PER_TICK);
	const internals = parser as unknown as ParserInternals;
	for (const method of [
		'parseIndirectObjectHeader',
		'skipWhitespaceAndComments',
		'parseObject',
		'matchKeyword',
	] as const)
		if (typeof internals[method] !== 'function') throw new Error('This version of pdf-lib is not supported.');
	const { context } = internals;
	const objectStreams: Parsed['objectStreams'] = [];
	const readAt = new Map<string, number>();
	let clock = 0;

	// Own properties shadow pdf-lib's methods for this parser and context only.
	const assign = context.assign;
	context.assign = (ref, object) => {
		readAt.set(ref.tag, ++clock);
		assign.call(context, ref, object);
	};
	// pdf-lib's PDFParser.parseIndirectObject, except that object streams are set aside.
	internals.parseIndirectObject = async () => {
		const ref = internals.parseIndirectObjectHeader();
		internals.skipWhitespaceAndComments();
		const object = internals.parseObject();
		internals.skipWhitespaceAndComments();
		internals.matchKeyword(ENDOBJ);
		const type = object instanceof PDFRawStream ? object.dict.lookup(name('Type')) : undefined;
		if (type === name('ObjStm')) objectStreams.push({ ref, stream: object as PDFRawStream, at: ++clock });
		else if (type === name('XRef')) PDFXRefStreamParser.forStream(object as PDFRawStream).parseIntoContext();
		else context.assign(ref, object);
		return ref;
	};
	// Finding the catalog waits until the object streams have been read.
	internals.maybeRecoverRoot = () => {};
	try {
		await parser.parseDocument();
	} catch {
		throw new Error(INVALID_MESSAGE);
	} finally {
		delete (context as Partial<PDFContext>).assign;
		delete (internals as Partial<ParserInternals>).maybeRecoverRoot;
	}
	return { parser: internals, context, objectStreams, readAt };
}

/**
 * Parse the object streams into the document, each after `prepare` (which decrypts it). An
 * object read from a stream replaces only objects read before that stream. Returns the tags of
 * the objects that came from object streams.
 */
async function readObjectStreams(
	parsed: Parsed,
	prepare: (ref: PDFRef, stream: PDFRawStream) => Promise<PDFRawStream>,
): Promise<Set<string>> {
	const { context, objectStreams, readAt } = parsed;
	const fromStreams = new Set<string>();
	const assign = context.assign;
	let count = 0;
	const tick = () => ++count % OBJECTS_PER_TICK === 0;
	for (const { ref, stream, at } of objectStreams) {
		context.assign = (objectRef, object) => {
			if ((readAt.get(objectRef.tag) ?? 0) > at) return;
			fromStreams.add(objectRef.tag);
			assign.call(context, objectRef, object);
		};
		try {
			await PDFObjectStreamParser.forStream(await prepare(ref, stream), tick).parseIntoContext();
		} catch {
			// A damaged object stream: keep what could be read, as pdf-lib does.
		} finally {
			delete (context as Partial<PDFContext>).assign;
		}
	}
	return fromStreams;
}

type DocumentConstructor = new (
	context: PDFContext,
	ignoreEncryption: boolean,
	updateMetadata: boolean,
) => PDFDocument;

/** pdf-lib's PDFDocument for a parsed context, checked as ~/lib/pdf's loadPdf checks it. */
function finish(parsed: Parsed): PDFDocument {
	parsed.parser.maybeRecoverRoot();
	let doc: PDFDocument;
	let count: number;
	try {
		doc = new (PDFDocument as unknown as DocumentConstructor)(parsed.context, true, false);
		count = doc.getPageCount();
	} catch {
		throw new Error(INVALID_MESSAGE);
	}
	if (count === 0) throw new Error('This PDF has no pages.');
	return doc;
}

// ----- Reading /Encrypt -----

function plainValue(context: PDFContext, value: PDFObject | undefined): unknown {
	const object = value instanceof PDFRef ? context.lookup(value) : value;
	if (object instanceof PDFName) return object.decodeText();
	if (object instanceof PDFNumber) return object.asNumber();
	if (object instanceof PDFBool) return object.asBoolean();
	if (object instanceof PDFString || object instanceof PDFHexString) return stringBytes(object);
	if (object instanceof PDFDict) {
		const out: Record<string, unknown> = {};
		for (const [key, entry] of object.entries()) out[key.decodeText()] = plainValue(context, entry);
		return out;
	}
	return undefined;
}

function readEncryptDict(context: PDFContext, dict: PDFDict): EncryptDict {
	const plain = plainValue(context, dict) as Record<string, unknown>;
	const typed = <T>(key: string, type: string) =>
		typeof plain[key] === type ? (plain[key] as T) : undefined;
	const bytes = (key: string) => (plain[key] instanceof Uint8Array ? (plain[key] as Uint8Array) : undefined);
	const filters = (plain.CF ?? {}) as Record<string, Record<string, unknown>>;
	const cf: EncryptDict['CF'] = {};
	for (const [key, value] of Object.entries(filters))
		if (value && typeof value === 'object' && !(value instanceof Uint8Array))
			cf[key] = {
				CFM: typeof value.CFM === 'string' ? value.CFM : undefined,
				Length: typeof value.Length === 'number' ? value.Length : undefined,
				AuthEvent: typeof value.AuthEvent === 'string' ? value.AuthEvent : undefined,
			};
	return {
		Filter: typed('Filter', 'string'),
		SubFilter: typed('SubFilter', 'string'),
		V: typed('V', 'number'),
		R: typed('R', 'number'),
		Length: typed('Length', 'number'),
		O: bytes('O'),
		U: bytes('U'),
		OE: bytes('OE'),
		UE: bytes('UE'),
		Perms: bytes('Perms'),
		P: typed('P', 'number'),
		EncryptMetadata: typed('EncryptMetadata', 'boolean'),
		CF: cf,
		StmF: typed('StmF', 'string'),
		StrF: typed('StrF', 'string'),
		EFF: typed('EFF', 'string'),
	};
}

function firstId(context: PDFContext): Uint8Array {
	const id = context.lookup(context.trailerInfo.ID);
	const first = id instanceof PDFArray ? id.lookup(0) : undefined;
	return first instanceof PDFString || first instanceof PDFHexString ? stringBytes(first) : new Uint8Array(0);
}

// ----- Walking strings and streams -----

type Job = () => Promise<void>;

async function runJobs(jobs: Job[], onProgress?: (done: number, total: number) => void): Promise<void> {
	for (let i = 0; i < jobs.length; i += BATCH) {
		await Promise.all(jobs.slice(i, i + BATCH).map((job) => job()));
		onProgress?.(Math.min(i + BATCH, jobs.length), jobs.length);
	}
}

const isSignature = (dict: PDFDict) => dict.has(name('ByteRange'));

/**
 * Queue a job for every string in `object` (not following references). The hex /Contents of a
 * signature dictionary is never encrypted (ISO 32000-2 §7.6.2).
 */
function collectStrings(
	object: PDFObject,
	replace: (value: PDFObject) => void,
	crypt: (bytes: Uint8Array) => Promise<Uint8Array>,
	jobs: Job[],
): void {
	if (object instanceof PDFString || object instanceof PDFHexString) {
		const bytes = stringBytes(object);
		jobs.push(async () => replace(stringObject(await crypt(bytes))));
	} else if (object instanceof PDFDict) {
		const signature = isSignature(object);
		for (const [key, value] of object.entries()) {
			if (signature && key === name('Contents') && value instanceof PDFHexString) continue;
			collectStrings(value, (v) => object.set(key, v), crypt, jobs);
		}
	} else if (object instanceof PDFArray) {
		object.asArray().forEach((value, i) => collectStrings(value, (v) => object.set(i, v), crypt, jobs));
	}
}

/** A stream's /Crypt filter, if its filter list starts with one: the crypt filter's name. Removes it from the dictionary. */
function takeCryptFilter(dict: PDFDict): string | undefined {
	const filter = dict.lookup(name('Filter'));
	const parms = dict.lookup(name('DecodeParms'));
	const first = filter instanceof PDFArray ? filter.lookup(0) : filter;
	if (first !== name('Crypt')) return undefined;
	const own = parms instanceof PDFArray ? parms.lookup(0) : parms;
	const cryptName = own instanceof PDFDict ? own.lookup(name('Name')) : undefined;
	if (filter instanceof PDFArray && filter.size() > 1) {
		filter.remove(0);
		if (parms instanceof PDFArray) parms.remove(0);
		else dict.delete(name('DecodeParms'));
	} else {
		dict.delete(name('Filter'));
		dict.delete(name('DecodeParms'));
	}
	return cryptName instanceof PDFName ? cryptName.decodeText() : 'Identity';
}

const XMP_START = /^\s*<(\?xpacket|x:xmpmeta|rdf:RDF)/;

/** The crypt method a stream uses, taking any /Crypt filter out of its dictionary. */
function streamMethod(cipher: Cipher, stream: PDFRawStream, rootMetadata: boolean): CryptMethod {
	const { params } = cipher;
	const own = params.v >= 4 ? takeCryptFilter(stream.dict) : undefined;
	if (own) return cipher.method(own);
	const type = stream.dict.lookup(name('Type'));
	if (type === name('XRef')) return 'identity';
	if (params.v >= 4 && !params.encryptMetadata && type === name('Metadata')) {
		// Only the document's own metadata stream is left unencrypted, but some writers leave
		// every XMP stream readable.
		const plain = new TextDecoder('latin1').decode(stream.contents.subarray(0, 40));
		if (rootMetadata || XMP_START.test(plain)) return 'identity';
	}
	return cipher.method(type === name('EmbeddedFile') ? params.eff : params.stmF);
}

function rootMetadataRef(context: PDFContext): PDFRef | undefined {
	const catalog = context.lookup(context.trailerInfo.Root);
	const metadata = catalog instanceof PDFDict ? catalog.get(name('Metadata')) : undefined;
	return metadata instanceof PDFRef ? metadata : undefined;
}

// ----- Encrypted documents -----

export interface EncryptionInfo {
	/** "AES-256", "AES-128", "RC4 128-bit"… */
	cipher: string;
	revision: number;
	/** What the permissions allow anyone who opens it without the owner password. */
	permissions: Set<Permission>;
	/** The XMP metadata is left readable. */
	plainMetadata: boolean;
	/** Only embedded files are encrypted (Acrobat's "encrypt only file attachments"). */
	attachmentsOnly: boolean;
}

export type Access = 'owner' | 'user';

export class EncryptedPdf {
	readonly info: EncryptionInfo;
	private used = false;

	constructor(
		private readonly parsed: Parsed,
		readonly params: SecurityParams,
		private readonly encryptRef: PDFRef | undefined,
	) {
		const methods = (filter: string) => params.filters[filter] ?? 'identity';
		this.info = {
			cipher: describeCipher(params),
			revision: params.r,
			permissions: allowedPermissions(params.p, params.r),
			plainMetadata: params.v >= 4 && !params.encryptMetadata,
			attachmentsOnly:
				params.v >= 4 &&
				methods(params.stmF) === 'identity' &&
				methods(params.strF) === 'identity' &&
				methods(params.eff) !== 'identity',
		};
	}

	/** Which password this is — "owner", "user" — or null when it is neither. Changes nothing. */
	async check(password: string): Promise<Access | null> {
		const result = await authenticate(this.params, password);
		return result ? (result.owner ? 'owner' : 'user') : null;
	}

	/**
	 * Decrypt every string and stream with `password` and drop the encryption, giving an ordinary
	 * pdf-lib document. Works once per load. Throws WRONG_PASSWORD for a wrong password.
	 */
	async decrypt(
		password: string,
		onProgress?: (done: number, total: number) => void,
	): Promise<{ doc: PDFDocument; access: Access }> {
		const auth = await authenticate(this.params, password);
		if (!auth) throw new Error(WRONG_PASSWORD);
		if (this.used) throw new Error('This PDF was already decrypted: open it again.');
		this.used = true;
		const doc = await this.decryptWith(auth, onProgress);
		return { doc, access: auth.owner ? 'owner' : 'user' };
	}

	private async decryptWith(
		auth: Authenticated,
		onProgress?: (done: number, total: number) => void,
	): Promise<PDFDocument> {
		const { parsed, params, encryptRef } = this;
		const { context } = parsed;
		const cipher = new Cipher(params, auth.key);

		// Object streams first: their objects are encrypted only as part of the stream.
		const fromStreams = await readObjectStreams(parsed, async (ref, stream) => {
			const method = streamMethod(cipher, stream, false);
			const plain = await cipher.decrypt(method, stream.contents, ref.objectNumber, ref.generationNumber);
			return PDFRawStream.of(stream.dict, plain);
		});

		const metadata = rootMetadataRef(context);
		const jobs: Job[] = [];
		const strings = cipher.method(params.strF);
		for (const [ref, object] of context.enumerateIndirectObjects()) {
			if (fromStreams.has(ref.tag) || ref === encryptRef) continue;
			const { objectNumber: num, generationNumber: gen } = ref;
			const decryptString = (bytes: Uint8Array) => cipher.decrypt(strings, bytes, num, gen);
			if (object instanceof PDFRawStream) {
				collectStrings(object.dict, () => {}, decryptString, jobs);
				const method = streamMethod(cipher, object, ref === metadata);
				jobs.push(async () => {
					const plain = await cipher.decrypt(method, object.contents, num, gen);
					context.assign(ref, PDFRawStream.of(object.dict, plain));
				});
			} else collectStrings(object, (value) => context.assign(ref, value), decryptString, jobs);
		}
		await runJobs(jobs, onProgress);

		if (encryptRef) context.delete(encryptRef);
		context.trailerInfo.Encrypt = undefined;
		return finish(parsed);
	}
}

export type LoadedPdf = { encrypted: false; doc: PDFDocument } | { encrypted: true; pdf: EncryptedPdf };

/**
 * Load a PDF, encrypted or not. Throws a readable Error for files that aren't PDFs and for
 * encryption this can't handle (certificates, unknown handlers).
 */
export async function loadAnyPdf(bytes: Uint8Array): Promise<LoadedPdf> {
	const parsed = await parse(bytes);
	const { context } = parsed;
	const encryptRef = context.trailerInfo.Encrypt;
	if (!encryptRef) {
		await readObjectStreams(parsed, async (_, stream) => stream);
		return { encrypted: false, doc: finish(parsed) };
	}
	const dict = context.lookup(encryptRef);
	if (!(dict instanceof PDFDict))
		throw new Error("This PDF's encryption settings are missing, so it can't be decrypted.");
	const params = securityParams(readEncryptDict(context, dict), firstId(context));
	return {
		encrypted: true,
		pdf: new EncryptedPdf(parsed, params, encryptRef instanceof PDFRef ? encryptRef : undefined),
	};
}

// ----- Encrypting -----

export type ProtectOptions = NewSecurity;

/**
 * Encrypt every string and stream of `doc` with AES-256 (revision 6) and serialise it, without
 * object streams. `doc` is changed and can't be used afterwards. The document's metadata stream
 * stays readable when `encryptMetadata` is false.
 */
export async function encryptPdf(
	doc: PDFDocument,
	options: ProtectOptions,
	onProgress?: (done: number, total: number) => void,
	random: RandomBytes = randomBytes,
): Promise<Uint8Array> {
	await doc.flush();
	const { context } = doc;
	const old = context.trailerInfo.Encrypt;
	if (old instanceof PDFRef) context.delete(old);

	// A permanent first /ID is kept; the second changes with every version.
	const oldId = context.lookup(context.trailerInfo.ID);
	const first = oldId instanceof PDFArray ? oldId.lookup(0) : undefined;
	const firstBytes =
		(first instanceof PDFString || first instanceof PDFHexString) && stringBytes(first).length
			? stringBytes(first)
			: random(16);
	const { params, key } = await createR6(options, firstBytes, random);
	const cipher = new Cipher(params, key, random);
	const method = cipher.method(params.stmF);
	const metadata = rootMetadataRef(context);

	const jobs: Job[] = [];
	for (const [ref, object] of context.enumerateIndirectObjects()) {
		const { objectNumber: num, generationNumber: gen } = ref;
		const encryptString = (bytes: Uint8Array) => cipher.encrypt(method, bytes, num, gen);
		if (object instanceof PDFStream) {
			const contents = object instanceof PDFRawStream ? object.contents : object.getContents();
			collectStrings(object.dict, () => {}, encryptString, jobs);
			if (ref === metadata && !options.encryptMetadata) {
				if (!(object instanceof PDFRawStream)) context.assign(ref, PDFRawStream.of(object.dict, contents));
				continue;
			}
			jobs.push(async () => {
				context.assign(ref, PDFRawStream.of(object.dict, await cipher.encrypt(method, contents, num, gen)));
			});
		} else collectStrings(object, (value) => context.assign(ref, value), encryptString, jobs);
	}
	await runJobs(jobs, onProgress);

	const stdCF = context.obj({ AuthEvent: 'DocOpen', CFM: 'AESV3', Length: 32 });
	const encrypt = context.obj({
		Filter: 'Standard',
		V: 5,
		R: 6,
		Length: 256,
		CF: context.obj({ StdCF: stdCF }),
		StmF: 'StdCF',
		StrF: 'StdCF',
		O: hex(params.o),
		U: hex(params.u),
		OE: hex(params.oe!),
		UE: hex(params.ue!),
		Perms: hex(params.perms!),
		P: params.p,
		EncryptMetadata: options.encryptMetadata,
	});
	context.trailerInfo.Encrypt = context.register(encrypt);
	context.trailerInfo.ID = context.obj([hex(firstBytes), hex(random(16))]);
	markExtension(context);
	return PDFWriter.forContext(context, OBJECTS_PER_TICK).serializeToBuffer();
}

/** Declare Adobe's extension level 8 to PDF 1.7, which AES-256 (revision 6) belongs to, as Acrobat and qpdf do. */
function markExtension(context: PDFContext): void {
	const catalog = context.lookup(context.trailerInfo.Root);
	if (!(catalog instanceof PDFDict)) return;
	let extensions = catalog.lookup(name('Extensions'));
	if (!(extensions instanceof PDFDict)) {
		extensions = context.obj({});
		catalog.set(name('Extensions'), extensions);
	}
	const adbe = (extensions as PDFDict).lookup(name('ADBE'));
	const level = adbe instanceof PDFDict ? adbe.lookup(name('ExtensionLevel')) : undefined;
	if (level instanceof PDFNumber && level.asNumber() >= 8) return;
	(extensions as PDFDict).set(name('ADBE'), context.obj({ BaseVersion: '1.7', ExtensionLevel: 8 }));
}

// ----- Helpers for the tools -----

/** Save a decrypted document as it is: no form appearances regenerated, no pages added. */
export function saveDecrypted(doc: PDFDocument): Promise<Uint8Array> {
	return doc.save({ addDefaultPage: false, updateFieldAppearances: false });
}

/** Permissions that the user password didn't allow. */
export function restrictions(info: EncryptionInfo): Permission[] {
	return ALL_PERMISSIONS.filter((permission) => !info.permissions.has(permission));
}

/** Whether the document is digitally signed (changing it breaks the signature). */
export function isSigned(context: PDFContext): boolean {
	for (const [, object] of context.enumerateIndirectObjects())
		if (object instanceof PDFDict && isSignature(object) && object.has(name('Contents'))) return true;
	return false;
}
