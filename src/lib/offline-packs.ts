/**
 * The optional downloads on the "Use offline" page. Pages and small files are always saved by the
 * service worker; large files (everything under vendor/, and big code chunks) are saved the first
 * time a tool uses them, or all at once from that page. The build groups them into these packs by
 * path prefix (see src/integrations/service-worker.ts) and writes the result to `offline.json`.
 */
export interface PackDefinition {
	id: string;
	label: string;
	/** Which tools need it, in a few words. */
	detail: string;
	/** Path prefixes (relative to the site's base) of the files in this pack. */
	match: string[];
}

export const PACKS: PackDefinition[] = [
	{
		id: 'pdf',
		label: 'PDF fonts and decoders',
		detail: 'Renders every PDF exactly, in all the PDF tools',
		match: ['vendor/pdfjs/'],
	},
	{
		id: 'libraries',
		label: 'Large libraries',
		detail: 'HEIC photos, diagrams, archive and AI tools',
		match: ['_astro/'],
	},
	{ id: 'ocr', label: 'Text recognition (OCR)', detail: 'OCR', match: ['vendor/tesseract/'] },
	{
		id: 'models',
		label: 'Image AI models',
		detail: 'Background Remover, Image Upscaler',
		match: ['vendor/models/'],
	},
	{ id: 'archives', label: '7-Zip', detail: 'Create and open archives', match: ['vendor/7zip/'] },
	{
		id: 'documents',
		label: 'Document Converter',
		detail: 'pandoc and Typst, for Word, PDF, EPUB and more',
		match: ['vendor/pandoc/', 'vendor/typst/'],
	},
	{ id: 'sql', label: 'SQL Studio', detail: 'DuckDB database engine', match: ['vendor/duckdb/'] },
	{
		id: 'python',
		label: 'Python Notebook',
		detail: 'Python with numpy, pandas and more',
		match: ['vendor/pyodide/'],
	},
	{
		id: 'pcap',
		label: 'Packet Capture Viewer',
		detail: "Wireshark's dissectors",
		match: ['vendor/wiregasm/'],
	},
	{
		id: 'ai-runtime',
		label: 'AI engine',
		detail: 'ONNX Runtime, for AI Chat with Files and the AI PII Redactor',
		match: ['vendor/ort/'],
	},
	{ id: 'linux', label: 'Linux Sandbox', detail: 'Alpine Linux and its packages', match: ['vendor/linux'] },
	{ id: 'other', label: 'Other files', detail: 'Everything else tools load on demand', match: [''] },
];

/** One file: its path relative to the base, its size in bytes and a short content hash. */
export type PackFile = [path: string, size: number, hash: string];

export interface Pack {
	id: string;
	label: string;
	detail: string;
	bytes: number;
	files: PackFile[];
}

export interface OfflineManifest {
	/** The service worker's version: changes with every deploy that changes a file. */
	version: string;
	/** Pages and small files, saved as soon as the service worker installs. */
	core: { files: number; bytes: number };
	packs: Pack[];
}

/** The pack a file belongs to: the first whose prefix matches, so `other` catches the rest. */
export function packFor(path: string): PackDefinition {
	return PACKS.find((pack) => pack.match.some((prefix) => path.startsWith(prefix)))!;
}

/** The Cache Storage cache that keeps large files across deploys, as long as they don't change. */
export const ASSET_CACHE = 'tooli-assets';

/** The key a large file is cached under: its URL plus its hash, so a changed file is fetched again. */
export function assetKey(base: string, path: string, hash: string): string {
	return `${base}${path}?v=${hash}`;
}

/** Header the "Use offline" page sends so the service worker leaves its downloads to it. */
export const DOWNLOAD_HEADER = 'x-tooli-offline';
