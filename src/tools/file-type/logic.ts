/**
 * Identify a file from its first bytes ("magic numbers") rather than its name,
 * and flag names that don't match the contents. Pure functions, no DOM.
 */

export type Category =
	'image' | 'audio' | 'video' | 'document' | 'archive' | 'program' | 'font' | 'data' | 'text';

export interface FileType {
	name: string;
	mime: string;
	/** Usual extensions, lowercase, without the dot. The first is the most common. */
	extensions: string[];
	category: Category;
	/** Extra facts found while sniffing, e.g. "Contains VBA macros". */
	notes?: string[];
}

export interface Detection {
	type: FileType | null;
	/** The file's extension, lowercase ('' if none). */
	extension: string;
	/** null when there's nothing to compare (no extension or unknown type). */
	extensionMatches: boolean | null;
	warning?: { level: 'danger' | 'info'; message: string };
}

/** How many leading bytes the detector needs (ISO images keep their signature at 32 KB). */
export const SAMPLE_BYTES = 64 * 1024;

const t = (
	name: string,
	mime: string,
	extensions: string[],
	category: Category,
	notes?: string[],
): FileType => ({ name, mime, extensions, category, ...(notes?.length ? { notes } : {}) });

const has = (b: Uint8Array, sig: ArrayLike<number> | string, at = 0): boolean => {
	const s = typeof sig === 'string' ? [...sig].map((c) => c.charCodeAt(0)) : sig;
	if (b.length < at + s.length) return false;
	for (let i = 0; i < s.length; i++) if (b[at + i] !== s[i]) return false;
	return true;
};
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32le = (b: Uint8Array, at: number) =>
	(b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
const u32be = (b: Uint8Array, at: number) =>
	((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;

const ZIP = t('ZIP archive', 'application/zip', ['zip'], 'archive');
const TIFF_EXTS = [
	'tif',
	'tiff',
	'dng',
	'nef',
	'arw',
	'orf',
	'rw2',
	'pef',
	'srw',
	'nrw',
	'3fr',
	'erf',
	'kdc',
	'raw',
];

/** File names (and the stored `mimetype` entry) from the local headers within the sample. */
function zipEntries(b: Uint8Array): { names: string[]; mimetype?: string } {
	const names: string[] = [];
	let mimetype: string | undefined;
	let pos = 0;
	while (pos + 30 <= b.length && has(b, [0x50, 0x4b, 0x03, 0x04], pos) && names.length < 500) {
		const flags = u16le(b, pos + 6);
		const method = u16le(b, pos + 8);
		const compressed = u32le(b, pos + 18);
		const nameLength = u16le(b, pos + 26);
		const extraLength = u16le(b, pos + 28);
		const name = new TextDecoder().decode(b.subarray(pos + 30, pos + 30 + nameLength));
		const dataStart = pos + 30 + nameLength + extraLength;
		names.push(name);
		if (name === 'mimetype' && method === 0)
			mimetype = ascii(b, dataStart, Math.min(dataStart + compressed, b.length)).trim();
		if (flags & 0x08) break; // sizes follow the data, so the next header can't be located
		pos = dataStart + compressed;
	}
	return { names, mimetype };
}

function detectZip(b: Uint8Array): FileType {
	const { names, mimetype } = zipEntries(b);
	const any = (test: (n: string) => boolean) => names.some(test);
	const macros = any((n) => /(^|\/)vbaProject\.bin$/i.test(n)) ? ['Contains VBA macros'] : [];
	if (mimetype === 'application/epub+zip') return t('EPUB e-book', mimetype, ['epub'], 'document');
	if (mimetype?.startsWith('application/vnd.oasis.opendocument.')) {
		const kind = mimetype.split('.').pop();
		const map: Record<string, [string, string]> = {
			text: ['OpenDocument text', 'odt'],
			spreadsheet: ['OpenDocument spreadsheet', 'ods'],
			presentation: ['OpenDocument presentation', 'odp'],
			graphics: ['OpenDocument drawing', 'odg'],
		};
		const [name, ext] = map[kind ?? ''] ?? ['OpenDocument file', 'odt'];
		return t(name, mimetype, [ext], 'document');
	}
	if (any((n) => n === '[Content_Types].xml' || n.startsWith('_rels/'))) {
		if (any((n) => n.startsWith('word/')))
			return t(
				'Word document',
				'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
				macros.length ? ['docm', 'docx'] : ['docx', 'docm', 'dotx'],
				'document',
				macros,
			);
		if (any((n) => n.startsWith('xl/')))
			return t(
				'Excel spreadsheet',
				'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
				macros.length ? ['xlsm', 'xlsx'] : ['xlsx', 'xlsm', 'xltx'],
				'document',
				macros,
			);
		if (any((n) => n.startsWith('ppt/')))
			return t(
				'PowerPoint presentation',
				'application/vnd.openxmlformats-officedocument.presentationml.presentation',
				macros.length ? ['pptm', 'pptx'] : ['pptx', 'pptm', 'potx'],
				'document',
				macros,
			);
		if (any((n) => n.startsWith('visio/')))
			return t('Visio drawing', 'application/vnd.ms-visio.drawing', ['vsdx'], 'document');
	}
	if (any((n) => n === 'AndroidManifest.xml'))
		return t('Android app (APK)', 'application/vnd.android.package-archive', ['apk', 'aab'], 'program');
	if (any((n) => n.startsWith('Payload/') && n.includes('.app/')))
		return t('iOS app (IPA)', 'application/octet-stream', ['ipa'], 'program');
	if (any((n) => n === 'AppxManifest.xml'))
		return t('Windows app package (MSIX/APPX)', 'application/msix', ['msix', 'appx'], 'program');
	if (any((n) => n === 'META-INF/MANIFEST.MF' || n.endsWith('.class')))
		return t('Java archive (JAR)', 'application/java-archive', ['jar', 'war', 'ear'], 'program');
	if (any((n) => n === 'manifest.json') && any((n) => n === 'META-INF/mozilla.rsa' || n.endsWith('.js'))) {
		return t('Browser extension or ZIP', 'application/zip', ['zip', 'xpi', 'crx'], 'archive');
	}
	if (any((n) => n === 'doc.kml'))
		return t('Google Earth KMZ', 'application/vnd.google-earth.kmz', ['kmz'], 'data');
	if (any((n) => n.endsWith('.sketch') || n === 'document.json'))
		return { ...ZIP, extensions: ['zip', 'sketch'] };
	return names.length
		? {
				...ZIP,
				notes: [
					`${names.length}${names.length === 500 ? '+' : ''} entr${names.length === 1 ? 'y' : 'ies'} seen, e.g. ${names.slice(0, 3).join(', ')}`,
				],
			}
		: ZIP;
}

function detectFtyp(b: Uint8Array): FileType {
	const size = Math.min(u32be(b, 0), b.length, 256);
	const brands = [ascii(b, 8, 12)];
	for (let at = 16; at + 4 <= size; at += 4) brands.push(ascii(b, at, at + 4));
	const is = (...list: string[]) => brands.some((x) => list.includes(x));
	const major = brands[0]!;
	if (is('avif', 'avis')) return t('AVIF image', 'image/avif', ['avif'], 'image');
	if (is('heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'))
		return t('HEIC image', 'image/heic', ['heic', 'heif'], 'image');
	if (is('mif1', 'msf1')) return t('HEIF image', 'image/heif', ['heif', 'heic'], 'image');
	if (major === 'crx ') return t('Canon RAW (CR3)', 'image/x-canon-cr3', ['cr3'], 'image');
	if (major === 'M4A ' || major === 'M4B ' || major === 'M4P ')
		return t('MPEG-4 audio (M4A)', 'audio/mp4', ['m4a', 'm4b', 'm4p'], 'audio');
	if (major === 'qt  ') return t('QuickTime video', 'video/quicktime', ['mov', 'qt'], 'video');
	if (major.startsWith('3g')) return t('3GP video', 'video/3gpp', ['3gp', '3g2'], 'video');
	if (major === 'M4V ' || major === 'M4VH' || major === 'M4VP')
		return t('MPEG-4 video (M4V)', 'video/x-m4v', ['m4v', 'mp4'], 'video');
	return t('MPEG-4 video', 'video/mp4', ['mp4', 'm4v', 'mov', 'm4a'], 'video');
}

function detectRiff(b: Uint8Array): FileType {
	const form = ascii(b, 8, 12);
	if (form === 'WEBP') return t('WebP image', 'image/webp', ['webp'], 'image');
	if (form === 'WAVE') return t('WAV audio', 'audio/wav', ['wav'], 'audio');
	if (form === 'AVI ') return t('AVI video', 'video/x-msvideo', ['avi'], 'video');
	if (form === 'ACON') return t('Animated cursor', 'application/x-navi-animation', ['ani'], 'image');
	return t(`RIFF container (${form.trim() || 'unknown'})`, 'application/octet-stream', ['riff'], 'data');
}

function detectPe(b: Uint8Array): FileType {
	const peAt = b.length >= 0x40 ? u32le(b, 0x3c) : 0;
	if (peAt && has(b, 'PE\0\0', peAt)) {
		const characteristics = u16le(b, peAt + 22);
		if (characteristics & 0x2000)
			return t(
				'Windows library (DLL)',
				'application/vnd.microsoft.portable-executable',
				['dll', 'sys', 'ocx', 'drv'],
				'program',
			);
		return t(
			'Windows program (EXE)',
			'application/vnd.microsoft.portable-executable',
			['exe', 'scr', 'com', 'efi'],
			'program',
		);
	}
	return t('DOS program', 'application/x-msdos-program', ['exe', 'com'], 'program');
}

function detectElf(b: Uint8Array): FileType {
	const type = b[5] === 2 ? (b[16]! << 8) | b[17]! : u16le(b, 16);
	const kind =
		{ 1: 'object file', 2: 'program', 3: 'program or shared library', 4: 'core dump' }[type] ?? 'file';
	return t(`Linux/Unix ${kind} (ELF)`, 'application/x-elf', ['', 'so', 'o', 'elf', 'bin', 'run'], 'program');
}

/** Ordered: more specific signatures come first. */
const BINARY_RULES: [(b: Uint8Array) => boolean, FileType | ((b: Uint8Array) => FileType)][] = [
	// Images
	[
		(b) => has(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		t('PNG image', 'image/png', ['png', 'apng'], 'image'),
	],
	[(b) => has(b, [0xff, 0xd8, 0xff]), t('JPEG image', 'image/jpeg', ['jpg', 'jpeg', 'jpe', 'jfif'], 'image')],
	[(b) => has(b, 'GIF87a') || has(b, 'GIF89a'), t('GIF image', 'image/gif', ['gif'], 'image')],
	[(b) => has(b, 'RIFF') && b.length >= 12, detectRiff],
	[(b) => has(b, 'ftyp', 4), detectFtyp],
	[
		(b) => has(b, [0xff, 0x0a]) || has(b, [0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]),
		t('JPEG XL image', 'image/jxl', ['jxl'], 'image'),
	],
	[
		(b) => has(b, [0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20]),
		t('JPEG 2000 image', 'image/jp2', ['jp2', 'jpx', 'j2k'], 'image'),
	],
	[
		(b) => (has(b, 'II*\0') || has(b, 'MM\0*')) && has(b, 'CR', 8),
		t('Canon RAW (CR2)', 'image/x-canon-cr2', ['cr2'], 'image'),
	],
	[
		(b) => has(b, 'II*\0') || has(b, 'MM\0*'),
		t('TIFF image (or camera RAW)', 'image/tiff', TIFF_EXTS, 'image'),
	],
	[
		(b) =>
			has(b, 'BM') &&
			b.length >= 26 &&
			u32le(b, 6) === 0 &&
			[12, 40, 52, 56, 64, 108, 124].includes(u32le(b, 14)),
		t('BMP image', 'image/bmp', ['bmp', 'dib'], 'image'),
	],
	[
		(b) => has(b, [0, 0, 1, 0]) && b.length >= 6 && u16le(b, 4) > 0 && u16le(b, 4) < 256,
		t('Windows icon', 'image/vnd.microsoft.icon', ['ico'], 'image'),
	],
	[
		(b) => has(b, [0, 0, 2, 0]) && b.length >= 6 && u16le(b, 4) > 0 && u16le(b, 4) < 256,
		t('Windows cursor', 'image/x-win-bitmap', ['cur'], 'image'),
	],
	[(b) => has(b, '8BPS'), t('Photoshop document', 'image/vnd.adobe.photoshop', ['psd', 'psb'], 'image')],
	[(b) => has(b, 'qoif'), t('QOI image', 'image/qoi', ['qoi'], 'image')],
	[(b) => has(b, [0x76, 0x2f, 0x31, 0x01]), t('OpenEXR image', 'image/x-exr', ['exr'], 'image')],
	// Documents
	[(b) => findPdf(b), t('PDF document', 'application/pdf', ['pdf'], 'document')],
	[
		(b) => has(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
		t(
			'Microsoft Office 97–2003 file or installer (OLE)',
			'application/x-ole-storage',
			['doc', 'xls', 'ppt', 'msg', 'msi', 'vsd', 'pub', 'dot', 'xlt', 'pps'],
			'document',
			['Could be a Word, Excel, PowerPoint or Outlook file, or an MSI installer'],
		),
	],
	[(b) => has(b, '{\\rtf'), t('Rich Text document', 'application/rtf', ['rtf'], 'document')],
	[
		(b) => has(b, '%!PS'),
		t('PostScript document', 'application/postscript', ['ps', 'eps', 'ai'], 'document'),
	],
	[(b) => has(b, 'AT&TFORM'), t('DjVu document', 'image/vnd.djvu', ['djvu', 'djv'], 'document')],
	// Archives
	[(b) => has(b, [0x50, 0x4b, 0x03, 0x04]), detectZip],
	[(b) => has(b, [0x50, 0x4b, 0x05, 0x06]) || has(b, [0x50, 0x4b, 0x07, 0x08]), ZIP],
	[(b) => has(b, [0x1f, 0x8b]), t('Gzip archive', 'application/gzip', ['gz', 'tgz', 'gzip'], 'archive')],
	[
		(b) => has(b, 'BZh') && b[3]! >= 0x31 && b[3]! <= 0x39,
		t('Bzip2 archive', 'application/x-bzip2', ['bz2', 'tbz2', 'tbz'], 'archive'),
	],
	[
		(b) => has(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]),
		t('XZ archive', 'application/x-xz', ['xz', 'txz'], 'archive'),
	],
	[
		(b) => has(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
		t('7-Zip archive', 'application/x-7z-compressed', ['7z'], 'archive'),
	],
	[(b) => has(b, 'Rar!\x1a\x07'), t('RAR archive', 'application/vnd.rar', ['rar'], 'archive')],
	[
		(b) => has(b, [0x28, 0xb5, 0x2f, 0xfd]),
		t('Zstandard archive', 'application/zstd', ['zst', 'tzst'], 'archive'),
	],
	[(b) => has(b, [0x04, 0x22, 0x4d, 0x18]), t('LZ4 archive', 'application/x-lz4', ['lz4'], 'archive')],
	[(b) => has(b, 'MSCF'), t('Windows cabinet', 'application/vnd.ms-cab-compressed', ['cab'], 'archive')],
	[
		(b) => has(b, '!<arch>\ndebian-binary'),
		t('Debian package', 'application/vnd.debian.binary-package', ['deb'], 'archive'),
	],
	[(b) => has(b, [0xed, 0xab, 0xee, 0xdb]), t('RPM package', 'application/x-rpm', ['rpm'], 'archive')],
	[
		(b) => has(b, 'xar!'),
		t('XAR archive (macOS installer)', 'application/x-xar', ['pkg', 'xar', 'xip'], 'archive'),
	],
	[(b) => has(b, 'ustar', 257), t('TAR archive', 'application/x-tar', ['tar'], 'archive')],
	[
		(b) => has(b, 'CD001', 0x8001),
		t('Disk image (ISO 9660)', 'application/x-iso9660-image', ['iso'], 'archive'),
	],
	[
		(b) => has(b, '!<arch>\n'),
		t('Unix archive (ar)', 'application/x-archive', ['a', 'ar', 'lib'], 'archive'),
	],
	// Programs
	[(b) => has(b, 'MZ'), detectPe],
	[(b) => has(b, [0x7f, 0x45, 0x4c, 0x46]), detectElf],
	[
		(b) =>
			[
				[0xfe, 0xed, 0xfa, 0xce],
				[0xfe, 0xed, 0xfa, 0xcf],
				[0xce, 0xfa, 0xed, 0xfe],
				[0xcf, 0xfa, 0xed, 0xfe],
			].some((s) => has(b, s)),
		t('macOS program (Mach-O)', 'application/x-mach-binary', ['', 'dylib', 'bundle', 'o'], 'program'),
	],
	[
		(b) => has(b, [0xca, 0xfe, 0xba, 0xbe]) && b.length >= 8 && u32be(b, 4) < 30,
		t('macOS universal program (Mach-O)', 'application/x-mach-binary', ['', 'dylib', 'bundle'], 'program'),
	],
	[
		(b) => has(b, [0xca, 0xfe, 0xba, 0xbe]),
		t('Java class file', 'application/java-vm', ['class'], 'program'),
	],
	[(b) => has(b, [0x00, 0x61, 0x73, 0x6d]), t('WebAssembly module', 'application/wasm', ['wasm'], 'program')],
	[(b) => has(b, 'dex\n'), t('Android Dalvik bytecode', 'application/octet-stream', ['dex'], 'program')],
	[
		(b) => has(b, [0x4c, 0, 0, 0, 0x01, 0x14, 0x02, 0]),
		t('Windows shortcut', 'application/x-ms-shortcut', ['lnk'], 'program', [
			'Shortcuts can launch programs with arguments',
		]),
	],
	// Audio & video
	[(b) => has(b, 'fLaC'), t('FLAC audio', 'audio/flac', ['flac'], 'audio')],
	[(b) => has(b, 'OggS') && has(b, 'OpusHead', 28), t('Opus audio', 'audio/ogg', ['opus', 'ogg'], 'audio')],
	[
		(b) => has(b, 'OggS') && has(b, '\x01vorbis', 28),
		t('Ogg Vorbis audio', 'audio/ogg', ['ogg', 'oga'], 'audio'),
	],
	[(b) => has(b, 'OggS'), t('Ogg media', 'application/ogg', ['ogg', 'ogv', 'oga', 'ogx'], 'video')],
	[(b) => has(b, 'ID3'), t('MP3 audio', 'audio/mpeg', ['mp3'], 'audio')],
	[
		(b) => has(b, 'FORM') && (has(b, 'AIFF', 8) || has(b, 'AIFC', 8)),
		t('AIFF audio', 'audio/aiff', ['aiff', 'aif', 'aifc'], 'audio'),
	],
	[(b) => has(b, 'MThd'), t('MIDI audio', 'audio/midi', ['mid', 'midi'], 'audio')],
	[(b) => has(b, '#!AMR'), t('AMR audio', 'audio/amr', ['amr'], 'audio')],
	[(b) => b[0] === 0xff && (b[1]! & 0xf6) === 0xf0, t('AAC audio (ADTS)', 'audio/aac', ['aac'], 'audio')],
	// MPEG Layer III frame sync with a valid bitrate index.
	[
		(b) => b[0] === 0xff && (b[1]! & 0xe6) === 0xe2 && b[2]! >> 4 !== 0x0f,
		t('MP3 audio', 'audio/mpeg', ['mp3'], 'audio'),
	],
	[
		(b) => has(b, [0x1a, 0x45, 0xdf, 0xa3]) && ascii(b, 0, 64).includes('webm'),
		t('WebM video', 'video/webm', ['webm'], 'video'),
	],
	[
		(b) => has(b, [0x1a, 0x45, 0xdf, 0xa3]),
		t('Matroska video', 'video/x-matroska', ['mkv', 'mka', 'mks'], 'video'),
	],
	[(b) => has(b, 'FLV\x01'), t('Flash video', 'video/x-flv', ['flv'], 'video')],
	[
		(b) => has(b, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11]),
		t('Windows Media (ASF)', 'video/x-ms-asf', ['wmv', 'wma', 'asf'], 'video'),
	],
	[(b) => has(b, [0, 0, 1, 0xba]), t('MPEG program stream', 'video/mpeg', ['mpg', 'mpeg', 'vob'], 'video')],
	[
		(b) => b.length >= 377 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47,
		t('MPEG transport stream', 'video/mp2t', ['ts', 'mts', 'm2ts'], 'video'),
	],
	// Fonts
	[(b) => has(b, 'wOFF'), t('WOFF font', 'font/woff', ['woff'], 'font')],
	[(b) => has(b, 'wOF2'), t('WOFF2 font', 'font/woff2', ['woff2'], 'font')],
	[(b) => has(b, 'OTTO'), t('OpenType font', 'font/otf', ['otf'], 'font')],
	[(b) => has(b, 'ttcf'), t('TrueType collection', 'font/collection', ['ttc'], 'font')],
	[
		(b) => has(b, [0, 1, 0, 0]) && b.length >= 12 && b[4] === 0 && b[5]! > 0 && b[5]! < 64,
		t('TrueType font', 'font/ttf', ['ttf'], 'font'),
	],
	// Data
	[
		(b) => has(b, 'SQLite format 3\0'),
		t('SQLite database', 'application/vnd.sqlite3', ['sqlite', 'sqlite3', 'db', 'db3'], 'data'),
	],
	[(b) => has(b, 'PAR1'), t('Parquet data', 'application/vnd.apache.parquet', ['parquet'], 'data')],
	[
		(b) => has(b, 'ARROW1'),
		t('Apache Arrow data', 'application/vnd.apache.arrow.file', ['arrow', 'feather'], 'data'),
	],
	[
		(b) => has(b, [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]),
		t('HDF5 data', 'application/x-hdf5', ['h5', 'hdf5', 'hdf'], 'data'),
	],
	[(b) => has(b, '\x93NUMPY'), t('NumPy array', 'application/octet-stream', ['npy'], 'data')],
	[(b) => has(b, 'DICM', 128), t('DICOM medical image', 'application/dicom', ['dcm', 'dicom'], 'image')],
	[(b) => has(b, 'BLENDER'), t('Blender scene', 'application/x-blender', ['blend'], 'data')],
	[
		(b) => has(b, [0x03, 0xd9, 0xa2, 0x9a]),
		t('KeePass database', 'application/x-keepass2', ['kdbx', 'kdb'], 'data'),
	],
	[
		(b) => has(b, 'LUKS\xba\xbe'),
		t('Encrypted disk (LUKS)', 'application/octet-stream', ['img', 'luks'], 'data'),
	],
	[(b) => has(b, 'SIMPLE  ='), t('FITS astronomy data', 'application/fits', ['fits', 'fit', 'fts'], 'data')],
];

function findPdf(b: Uint8Array): boolean {
	// The spec allows junk before the header, within the first kilobyte.
	const limit = Math.min(b.length - 5, 1024);
	for (let i = 0; i <= limit; i++) if (has(b, '%PDF-', i)) return true;
	return false;
}

const SCRIPT_TYPES: [RegExp, FileType][] = [
	[
		/\b(ba|z|k|da|fi)?sh\b/,
		t('Shell script', 'text/x-shellscript', ['sh', 'bash', 'zsh', 'command', ''], 'text'),
	],
	[/\bpython[\d.]*\b/, t('Python script', 'text/x-python', ['py', 'pyw', ''], 'text')],
	[/\bnode\b|\bdeno\b|\bbun\b/, t('JavaScript script', 'text/javascript', ['js', 'mjs', 'cjs', ''], 'text')],
	[/\bperl\b/, t('Perl script', 'text/x-perl', ['pl', 'pm', ''], 'text')],
	[/\bruby\b/, t('Ruby script', 'text/x-ruby', ['rb', ''], 'text')],
	[/\bphp\b/, t('PHP script', 'application/x-httpd-php', ['php', ''], 'text')],
];

/** Drop a multi-byte UTF-8 character cut off at the end of a sample. */
export function trimPartialUtf8(bytes: Uint8Array): Uint8Array {
	let i = bytes.length - 1;
	let continuation = 0;
	while (i >= 0 && continuation < 3 && (bytes[i]! & 0xc0) === 0x80) {
		i--;
		continuation++;
	}
	if (i < 0) return bytes;
	const lead = bytes[i]!;
	const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
	return needed > continuation + 1 ? bytes.subarray(0, i) : bytes;
}

function detectText(b: Uint8Array): FileType | null {
	const sample = b.subarray(0, 8192);
	if (sample.includes(0)) return null;
	let text: string;
	try {
		text = new TextDecoder('utf-8', { fatal: true }).decode(trimPartialUtf8(sample));
	} catch {
		return null;
	}
	const control = [...text.slice(0, 2048)].filter((c) => c < ' ' && !'\t\n\r\f\v\x1b'.includes(c)).length;
	if (control > 8) return null;

	const start = text.replace(/^\uFEFF/, '').trimStart();
	const head = start.slice(0, 512).toLowerCase();
	if (start.startsWith('#!')) {
		const line = start.split('\n', 1)[0]!;
		for (const [re, type] of SCRIPT_TYPES) if (re.test(line)) return type;
		return t('Script', 'text/plain', ['', 'sh'], 'text', [line.slice(0, 80)]);
	}
	const pem = /^-----BEGIN ([A-Z0-9 ]+)-----/.exec(start);
	if (pem) {
		const label = pem[1]!;
		if (label.includes('PRIVATE KEY'))
			return t(`Private key (${label})`, 'application/x-pem-file', ['pem', 'key'], 'data', [
				'Keep this secret',
			]);
		if (label.includes('CERTIFICATE'))
			return t('Certificate (PEM)', 'application/x-pem-file', ['pem', 'crt', 'cer'], 'data');
		if (label.includes('PGP'))
			return t(
				`PGP ${label.replace('PGP ', '').toLowerCase()}`,
				'application/pgp-keys',
				['asc', 'gpg', 'pgp'],
				'data',
			);
		return t(`PEM data (${label})`, 'application/x-pem-file', ['pem'], 'data');
	}
	if (start.startsWith('openssh-key-v1') || /^ssh-(rsa|ed25519|dss) /.test(start))
		return t('SSH key', 'text/plain', ['pub', ''], 'data');
	if (
		head.startsWith('<!doctype html') ||
		head.startsWith('<html') ||
		/^<(head|body|meta|script)\b/.test(head)
	) {
		return t('HTML document', 'text/html', ['html', 'htm', 'xhtml'], 'document');
	}
	if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(start)) {
		return t('SVG image', 'image/svg+xml', ['svg'], 'image');
	}
	if (head.startsWith('<?xml'))
		return t(
			'XML document',
			'application/xml',
			['xml', 'plist', 'xsd', 'xsl', 'rss', 'atom', 'kml', 'gpx'],
			'data',
		);
	if (/^[{[]/.test(start)) {
		try {
			JSON.parse(text);
			return t('JSON data', 'application/json', ['json', 'geojson', 'map', 'webmanifest'], 'data');
		} catch {
			if (b.length >= 8192) return t('JSON data (probably)', 'application/json', ['json'], 'data');
		}
	}
	if (/^(from[ :]|received:|return-path:|delivered-to:|mime-version:)/i.test(start))
		return t('Email message', 'message/rfc822', ['eml', 'mbox'], 'document');
	if (head.startsWith('begin:vcard'))
		return t('Contact card (vCard)', 'text/vcard', ['vcf', 'vcard'], 'data');
	if (head.startsWith('begin:vcalendar'))
		return t('Calendar (iCalendar)', 'text/calendar', ['ics', 'ical'], 'data');
	if (start.startsWith('WEBVTT')) return t('WebVTT subtitles', 'text/vtt', ['vtt'], 'text');
	if (/^1\r?\n\d\d:\d\d:\d\d,\d{3} --> /.test(start))
		return t('SubRip subtitles', 'application/x-subrip', ['srt'], 'text');
	return t(
		'Plain text',
		'text/plain',
		[
			'txt',
			'md',
			'csv',
			'tsv',
			'log',
			'ini',
			'cfg',
			'conf',
			'yaml',
			'yml',
			'toml',
			'json',
			'xml',
			'js',
			'ts',
			'css',
			'sql',
			'env',
			'c',
			'h',
			'py',
			'java',
			'go',
			'rs',
			'rb',
			'php',
			'bat',
			'ps1',
			'',
		],
		'text',
	);
}

export function detectType(bytes: Uint8Array): FileType | null {
	// A byte-order mark means text, even if the bytes after it look like a binary signature.
	if (has(bytes, [0xff, 0xfe]) || has(bytes, [0xfe, 0xff]))
		return t('Text (UTF-16)', 'text/plain', ['txt'], 'text');
	for (const [test, result] of BINARY_RULES) {
		if (test(bytes)) return typeof result === 'function' ? result(bytes) : result;
	}
	return bytes.length ? detectText(bytes) : t('Empty file', 'application/x-empty', [], 'data');
}

export function extensionOf(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? '';
	const dot = base.lastIndexOf('.');
	return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Detect the type and compare it with the file name. */
export function detect(bytes: Uint8Array, name: string): Detection {
	const type = detectType(bytes);
	const extension = extensionOf(name);
	if (!type || type.name === 'Empty file') return { type, extension, extensionMatches: null };
	const plainText = type.category === 'text' && type.name === 'Plain text';
	if (!extension) {
		const executable = type.category === 'program';
		return {
			type,
			extension,
			extensionMatches: type.extensions.includes('') ? true : null,
			...(executable && !type.extensions.includes('')
				? { warning: { level: 'info' as const, message: `This is a ${type.name} without an extension.` } }
				: {}),
		};
	}
	// Plain text can legitimately have any text-ish extension.
	const matches = type.extensions.includes(extension) || (plainText && !BINARY_EXTENSIONS.has(extension));
	if (matches) return { type, extension, extensionMatches: true };
	if (type.category === 'program') {
		return {
			type,
			extension,
			extensionMatches: false,
			warning: {
				level: 'danger',
				message: `Named “.${extension}” but it is a ${type.name}. Don't open it unless you trust where it came from.`,
			},
		};
	}
	return {
		type,
		extension,
		extensionMatches: false,
		warning: {
			level: 'info',
			message: `Named “.${extension}” but the content is ${article(type.name)} ${type.name} (usually .${type.extensions.find(Boolean) ?? '?'}).`,
		},
	};
}

/** Extensions that should never hold plain text, so a text file using one is suspicious. */
const BINARY_EXTENSIONS = new Set([
	'pdf',
	'jpg',
	'jpeg',
	'png',
	'gif',
	'webp',
	'zip',
	'docx',
	'xlsx',
	'pptx',
	'doc',
	'xls',
	'ppt',
	'exe',
	'dll',
	'mp3',
	'mp4',
	'mov',
	'avi',
	'mkv',
	'wav',
	'flac',
	'heic',
	'avif',
	'gz',
	'7z',
	'rar',
	'iso',
	'dmg',
	'apk',
	'jar',
	'woff',
	'woff2',
]);

const article = (word: string) => (/^[aeiou]/i.test(word) && !/^(uni|eu|one)/i.test(word) ? 'an' : 'a');

/** Classic hex dump: offset, 16 bytes in hex (two groups of 8), printable ASCII. */
export function hexDump(bytes: Uint8Array, length = 64): string {
	const lines: string[] = [];
	const end = Math.min(bytes.length, length);
	for (let offset = 0; offset < end; offset += 16) {
		const row = bytes.subarray(offset, Math.min(offset + 16, end));
		const hex = [...row].map((x) => x.toString(16).padStart(2, '0'));
		const left = hex.slice(0, 8).join(' ').padEnd(23);
		const right = hex.slice(8).join(' ').padEnd(23);
		const text = [...row].map((x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : '.')).join('');
		lines.push(`${offset.toString(16).padStart(8, '0')}  ${left}  ${right}  |${text}|`);
	}
	return lines.join('\n');
}
