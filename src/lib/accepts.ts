/**
 * Matching files against the `accepts` lists tools declare in meta.ts, for the "Open with Tooli"
 * chooser and the web app manifest's file handlers. Pure: no DOM.
 */

/** MIME types by extension, for files the browser or OS reports without a type (HEIC on Windows, .env…). */
const MIME_BY_EXTENSION: Record<string, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	jfif: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	gif: 'image/gif',
	avif: 'image/avif',
	heic: 'image/heic',
	heif: 'image/heif',
	bmp: 'image/bmp',
	tif: 'image/tiff',
	tiff: 'image/tiff',
	svg: 'image/svg+xml',
	ico: 'image/x-icon',
	pdf: 'application/pdf',
	zip: 'application/zip',
	json: 'application/json',
	txt: 'text/plain',
	csv: 'text/csv',
	pem: 'application/x-pem-file',
	crt: 'application/x-x509-ca-cert',
	cer: 'application/x-x509-ca-cert',
	der: 'application/x-x509-ca-cert',
	mp4: 'video/mp4',
	m4v: 'video/mp4',
	mov: 'video/quicktime',
	webm: 'video/webm',
	mkv: 'video/x-matroska',
	mp3: 'audio/mpeg',
	m4a: 'audio/mp4',
	aac: 'audio/aac',
	wav: 'audio/wav',
	ogg: 'audio/ogg',
	oga: 'audio/ogg',
	opus: 'audio/ogg',
	flac: 'audio/flac',
};

/** The extensions `image/*`, `video/*` and `audio/*` stand for in the manifest, which needs concrete types. */
const WILDCARD_EXTENSIONS: Record<string, string[]> = {
	'image/*': ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff'],
	'video/*': ['mp4', 'm4v', 'mov', 'webm', 'mkv'],
	'audio/*': ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'],
};

export interface FileLike {
	name: string;
	type: string;
}

/** Lower-case extension without the dot, or '' when there is none. */
export function extensionOf(name: string): string {
	const match = /\.([^./\\]+)$/.exec(name);
	return match ? match[1]!.toLowerCase() : '';
}

/** The file's MIME type, guessed from its extension when the browser gives none. */
export function typeOf(file: FileLike): string {
	return (file.type || MIME_BY_EXTENSION[extensionOf(file.name)] || '').toLowerCase();
}

/** Whether a file matches an accept list (`image/*`, `application/pdf`, `.pdf`, `*\/*`). */
export function accepts(patterns: readonly string[], file: FileLike): boolean {
	const type = typeOf(file);
	const extension = extensionOf(file.name);
	return patterns.some((raw) => {
		const pattern = raw.trim().toLowerCase();
		if (pattern === '*/*' || pattern === '*') return true;
		if (pattern.startsWith('.')) return extension !== '' && pattern === `.${extension}`;
		if (pattern.endsWith('/*')) return type.startsWith(pattern.slice(0, -1));
		return type === pattern;
	});
}

export interface Ranked<T> {
	/** Tools that open every file. */
	all: T[];
	/** Tools that open some of the files, but not all. */
	some: T[];
}

/**
 * Split tools into those that can open all of the files and those that can open some.
 * Catch-all tools (`*\/*`) go last, so specific tools are suggested first.
 */
export function toolsFor<T extends { accepts?: readonly string[] }>(
	tools: readonly T[],
	files: readonly FileLike[],
): Ranked<T> {
	const all: T[] = [];
	const some: T[] = [];
	const generic = (tool: T) => tool.accepts!.some((p) => p === '*/*' || p === '*');
	for (const tool of tools) {
		if (!tool.accepts?.length || !files.length) continue;
		const matches = files.filter((file) => accepts(tool.accepts!, file)).length;
		if (matches === files.length) all.push(tool);
		else if (matches > 0) some.push(tool);
	}
	const byGeneric = (a: T, b: T) => Number(generic(a)) - Number(generic(b));
	return { all: all.sort(byGeneric), some: some.sort(byGeneric) };
}

/**
 * The `accept` map for a manifest file handler (`{ "image/png": [".png"] }`) covering every
 * tool's accept list. Catch-alls and extensions of no well-known type are left out.
 */
export function manifestAccept(lists: readonly (readonly string[])[]): Record<string, string[]> {
	const map = new Map<string, Set<string>>();
	const add = (type: string, extension: string) => {
		if (!map.has(type)) map.set(type, new Set());
		map.get(type)!.add(`.${extension}`);
	};
	const extensionsFor = (type: string) =>
		Object.entries(MIME_BY_EXTENSION)
			.filter(([, mime]) => mime === type)
			.map(([extension]) => extension);

	for (const pattern of lists.flat().map((p) => p.trim().toLowerCase())) {
		if (pattern === '*/*' || pattern === '*') continue;
		if (WILDCARD_EXTENSIONS[pattern]) {
			for (const extension of WILDCARD_EXTENSIONS[pattern]) add(MIME_BY_EXTENSION[extension]!, extension);
		} else if (pattern.startsWith('.')) {
			// Only well-known types: "Open with Tooli" on every .docx or .env would be noise.
			const extension = pattern.slice(1);
			const type = MIME_BY_EXTENSION[extension];
			if (type) add(type, extension);
		} else if (!pattern.endsWith('/*')) {
			for (const extension of extensionsFor(pattern)) add(pattern, extension);
		}
	}
	return Object.fromEntries(
		[...map]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([type, extensions]) => [type, [...extensions].sort()]),
	);
}
