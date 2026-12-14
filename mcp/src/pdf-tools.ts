/**
 * PDF tools for local files: thin wrappers around the site's PDF logic modules
 * (`../../src/tools/pdf-*\/logic.ts` and `../../src/lib/pdf*.ts`), which stay the single source of
 * truth. pdf-lib does the editing; text extraction uses pdf.js's Node build. Same file rules as
 * the other file tools: inputs are only read, outputs are new files (see ./files.ts).
 */
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { formatBytes, sizeChange, uniqueNames } from '~/lib/file-utils';
import { describePages, INVALID_MESSAGE, loadPdf, pageRuns, pageSet } from '~/lib/pdf';
import { pageFrame, viewSize } from '~/lib/pdf-stamp';
import { compressPdf, describeResult, isSigned } from '~/tools/pdf-compress/logic';
import { mergePdfs } from '~/tools/pdf-merge/logic';
import { SHEETS } from '~/tools/pdf-n-up/logic';
import {
	addPageNumbers,
	DEFAULTS as NUMBERING_DEFAULTS,
	describeLabels,
	planLabels,
	POSITIONS,
	type NumberingOptions,
} from '~/tools/pdf-page-numbers/logic';
import { pageAngles, rotatePdf, selectPages, describeTurns } from '~/tools/pdf-rotate/logic';
import { describePlan, planSplit, splitPdf, type SplitMode as SiteSplitMode } from '~/tools/pdf-split/logic';
import { describeText, joinPages, pageText, toRuns, type TextItemLike } from '~/tools/pdf-to-text/logic';
import {
	addWatermark,
	checkOptions as checkWatermark,
	DEFAULTS as WATERMARK_DEFAULTS,
	describeWatermark,
	type WatermarkOptions,
} from '~/tools/pdf-watermark/logic';
import { ensureFolder, readFile, readFiles, siblingPath, writeAllNew, writeNew } from './files.js';
import { pdfMetadata, type PdfMetadataResult } from './tools.js';

// Public types are declared here rather than re-exported from the site's modules, so the
// package's type declarations stand alone.
export type PdfFont = 'helvetica' | 'helvetica-bold' | 'times' | 'times-bold' | 'courier';
export type NumberPosition =
	'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
export type SplitMode = 'ranges' | 'each' | 'every' | 'extract' | 'remove';
export type TextLayout = 'lines' | 'paragraphs';
export type PageBreak = 'blank' | 'marker' | 'formfeed' | 'none';

export const PDF_FONTS: readonly PdfFont[] = [
	'helvetica',
	'helvetica-bold',
	'times',
	'times-bold',
	'courier',
];
export const NUMBER_POSITIONS = Object.keys(POSITIONS) as NumberPosition[];
export const SPLIT_MODES: readonly SplitMode[] = ['ranges', 'each', 'every', 'extract', 'remove'];

/** Most files one pdf_split call writes. */
export const MAX_SPLIT_FILES = 1000;
/** Most characters pdf_to_text returns inline; write to a file for more. */
export const MAX_TEXT_CHARACTERS = 200_000;

// ---------------------------------------------------------------------------
// pdf_info

export interface PdfPageSize {
	/** The pages with this size, e.g. "1-3, 5". */
	pages: string;
	/** As displayed (visible area, after rotation), in points (1/72 inch). */
	width: number;
	height: number;
	/** The same in millimetres, e.g. "210 × 297 mm". */
	millimetres: string;
	/** e.g. "A4 portrait", when it is a common paper size. */
	paper?: string;
	/** Clockwise rotation the page is displayed with. */
	rotation: number;
}

export interface PdfInfoResult {
	path: string;
	bytes: number;
	size: string;
	/** From the file header, e.g. "1.7". */
	version: string | null;
	pages: number | null;
	pageSizes: PdfPageSize[];
	/** Password-protected or restricted. The other PDF tools refuse encrypted files. */
	encrypted: boolean;
	/** Has a digital signature; any change made with these tools invalidates it. */
	signed: boolean;
	formFields: number;
	/** Document info and XMP; null for encrypted files, whose info can't be read here. */
	metadata: Omit<PdfMetadataResult, 'path' | 'pages'> | null;
}

const PASSWORD_MESSAGE = "This PDF is password-protected, so its text can't be read here.";

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

function paperName(width: number, height: number): string | undefined {
	for (const sheet of Object.values(SHEETS)) {
		const near = (a: number, b: number) => Math.abs(a - b) <= 1.5;
		if (near(width, sheet.width) && near(height, sheet.height)) return `${sheet.label} portrait`;
		if (near(width, sheet.height) && near(height, sheet.width)) return `${sheet.label} landscape`;
	}
	return undefined;
}

function pageSizes(doc: PDFDocument): PdfPageSize[] {
	const groups = new Map<string, { width: number; height: number; rotation: number; pages: number[] }>();
	doc.getPages().forEach((page, index) => {
		const frame = pageFrame(page);
		const view = viewSize(frame);
		const width = round(view.width);
		const height = round(view.height);
		const key = `${width}x${height}@${frame.rotation}`;
		const group = groups.get(key) ?? { width, height, rotation: frame.rotation, pages: [] };
		group.pages.push(index);
		groups.set(key, group);
	});
	return [...groups.values()].map((group) => {
		const paper = paperName(group.width, group.height);
		const mm = (pt: number) => Math.round((pt / 72) * 25.4);
		return {
			pages: pageRuns(group.pages).join(', '),
			width: group.width,
			height: group.height,
			millimetres: `${mm(group.width)} × ${mm(group.height)} mm`,
			...(paper ? { paper } : {}),
			rotation: group.rotation,
		};
	});
}

/** Pages, page sizes, version, encryption, signatures, form fields and metadata of a PDF. Changes nothing. */
export async function pdfInfo(path: string): Promise<PdfInfoResult> {
	const source = resolve(path);
	const bytes = readFile(source);
	let doc: PDFDocument;
	try {
		doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
	} catch {
		throw new Error(INVALID_MESSAGE);
	}
	const header = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
	const encrypted = doc.isEncrypted;
	let count: number | null = null;
	let sizes: PdfPageSize[] = [];
	try {
		count = doc.getPageCount();
		sizes = pageSizes(doc);
	} catch {
		// Some encrypted files keep their page tree where it can't be read without the password.
		if (!encrypted) throw new Error(INVALID_MESSAGE);
	}
	let formFields = 0;
	try {
		formFields = encrypted ? 0 : doc.getForm().getFields().length;
	} catch {
		// A broken form isn't worth failing over.
	}
	let metadata: PdfInfoResult['metadata'] = null;
	if (!encrypted) {
		const { path: _, pages: __, ...meta } = await pdfMetadata(source);
		metadata = meta;
	}
	return {
		path: source,
		bytes: bytes.length,
		size: formatBytes(bytes.length),
		version: /%PDF-(\d\.\d)/.exec(header)?.[1] ?? null,
		pages: count,
		pageSizes: sizes,
		encrypted,
		signed: isSigned(doc.context),
		formFields,
		metadata,
	};
}

// ---------------------------------------------------------------------------
// Shared

/** Load a PDF the other tools may change, naming the file in errors. */
async function pageCount(path: string, bytes: Uint8Array): Promise<number> {
	try {
		return (await loadPdf(bytes)).getPageCount();
	} catch (err) {
		throw new Error(`${path}: ${(err as Error).message}`);
	}
}

export interface PdfWriteResult {
	input: string;
	output: string;
	pages: number;
	bytesBefore: number;
	bytesAfter: number;
	/** What was done, in a sentence. */
	description: string;
}

const result = (
	input: string,
	output: string,
	pages: number,
	before: Uint8Array,
	after: Uint8Array,
	description: string,
): PdfWriteResult => ({
	input,
	output,
	pages,
	bytesBefore: before.length,
	bytesAfter: after.length,
	description,
});

function defined<T extends object>(values: T): Partial<T> {
	return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---------------------------------------------------------------------------
// pdf_merge

export interface PdfMergeResult {
	inputs: { path: string; pages: number }[];
	output: string;
	pages: number;
	bytes: number;
}

/**
 * Join PDFs, in the order given, into a new PDF. Pages keep their content, links and annotations;
 * bookmarks, forms and document metadata are not copied.
 */
export async function pdfMerge(paths: readonly string[], outputPath: string): Promise<PdfMergeResult> {
	if (paths.length < 2) throw new Error('Give at least two PDFs to merge.');
	const sources = paths.map((path) => resolve(path));
	const files = readFiles(sources);
	const counts: number[] = [];
	for (const [i, bytes] of files.entries()) counts.push(await pageCount(sources[i]!, bytes));
	const merged = await mergePdfs(files);
	const output = writeNew(outputPath, merged, sources);
	return {
		inputs: sources.map((path, i) => ({ path, pages: counts[i]! })),
		output,
		pages: counts.reduce((a, b) => a + b, 0),
		bytes: merged.length,
	};
}

// ---------------------------------------------------------------------------
// pdf_split

export interface PdfSplitOptions {
	/**
	 * ranges: one file per comma-separated item of `pages` ("1-3, 4-6, 7-");
	 * each: one file per page (of `pages`, or all); every: files of `every` pages;
	 * extract: one file with `pages`; remove: one file without `pages`.
	 */
	mode?: SplitMode;
	pages?: string;
	every?: number;
	/** Folder for the files; created if missing (its parent must exist). Default: the input's folder. */
	outputDir?: string;
}

export interface PdfSplitResult {
	input: string;
	outputDir: string;
	description: string;
	files: { path: string; pages: string; bytes: number }[];
}

/** Split a PDF into new files named `<name>-p1-3.pdf`, `<name>-p4.pdf` … */
export async function pdfSplit(path: string, options: PdfSplitOptions = {}): Promise<PdfSplitResult> {
	const source = resolve(path);
	const bytes = readFile(source);
	const count = await pageCount(source, bytes);
	const mode = options.mode ?? (options.pages?.trim() ? 'ranges' : 'each');
	if (!SPLIT_MODES.includes(mode))
		throw new Error(`Unknown mode "${String(mode)}". Choose from: ${SPLIT_MODES.join(', ')}.`);
	if (mode === 'every' && options.every === undefined)
		throw new Error('Give every: how many pages each file should have.');
	const parts = planSplit(mode as SiteSplitMode, options.pages ?? '', count, options.every ?? 1);
	if (parts.length > MAX_SPLIT_FILES)
		throw new Error(
			`That would make ${parts.length} files; the limit is ${MAX_SPLIT_FILES}. Use larger ranges.`,
		);
	const ext = extname(source);
	const base = basename(source, ext);
	const names = uniqueNames(parts.map((part) => `${base}-${part.label}.pdf`));
	// Check the folder and names before the (possibly long) split, so a mistake fails fast.
	const folder = options.outputDir === undefined ? dirname(source) : ensureFolder(options.outputDir);
	const targets = names.map((name) => join(folder, name));
	const outputs = await splitPdf(bytes, parts);
	const written = writeAllNew(
		targets.map((target, i) => ({ path: target, data: outputs[i]! })),
		[source],
	);
	return {
		input: source,
		outputDir: folder,
		description: describePlan(parts),
		files: written.map((file, i) => ({
			path: file,
			pages: pageRuns(parts[i]!.pages).join(', '),
			bytes: outputs[i]!.length,
		})),
	};
}

// ---------------------------------------------------------------------------
// pdf_rotate

/** Turn pages clockwise by `angle` (90, 180, 270; -90 is 270), adding to any rotation they have. */
export async function pdfRotate(
	path: string,
	options: { angle: number; pages?: string; outputPath?: string },
): Promise<PdfWriteResult> {
	if (![90, 180, 270, -90, -180, -270].includes(options.angle))
		throw new Error('Choose an angle of 90, 180 or 270 degrees (clockwise; -90 turns anticlockwise).');
	const source = resolve(path);
	const bytes = readFile(source);
	const count = await pageCount(source, bytes);
	const angles = pageAngles(count, selectPages(options.pages ?? '', count), options.angle);
	const rotated = await rotatePdf(bytes, angles);
	const output = writeNew(options.outputPath ?? siblingPath(source, '-rotated'), rotated, source);
	return result(source, output, count, bytes, rotated, describeTurns(angles));
}

// ---------------------------------------------------------------------------
// pdf_compress

export interface PdfCompressResult {
	input: string;
	/** null when the PDF couldn't be made smaller: then nothing is written. */
	output: string | null;
	bytesBefore: number;
	bytesAfter: number;
	change: string;
	description: string;
}

/**
 * Lossless structure optimisation: merge duplicate objects and fonts, recompress streams with
 * Deflate, drop unused objects and (unless `removeExtras` is false) XMP metadata, page thumbnails
 * and private application data. Images are kept exactly as they are: resizing and re-encoding
 * them needs an image codec, which the website has in the browser and Node doesn't. Writes
 * nothing when the result isn't smaller.
 */
export async function pdfCompress(
	path: string,
	options: { removeExtras?: boolean; outputPath?: string } = {},
): Promise<PdfCompressResult> {
	const source = resolve(path);
	const bytes = readFile(source);
	await pageCount(source, bytes);
	const compressed = await compressPdf(bytes, {
		images: false,
		dpi: 0,
		quality: 85,
		removeExtras: options.removeExtras ?? true,
	});
	if (compressed.bytes.length >= bytes.length) {
		return {
			input: source,
			output: null,
			bytesBefore: bytes.length,
			bytesAfter: bytes.length,
			change: '±0%',
			description:
				'Already as small as lossless optimisation can make it, so nothing was written. Shrinking its images needs the website (Compress PDF), which has a browser image codec.',
		};
	}
	const output = writeNew(options.outputPath ?? siblingPath(source, '-compressed'), compressed.bytes, source);
	return {
		input: source,
		output,
		bytesBefore: bytes.length,
		bytesAfter: compressed.bytes.length,
		change: `${sizeChange(bytes.length, compressed.bytes.length)} (${formatBytes(bytes.length)} → ${formatBytes(compressed.bytes.length)})`,
		description: describeResult(compressed),
	};
}

// ---------------------------------------------------------------------------
// pdf_page_numbers

export interface PageNumberOptions {
	/** The text: {n} is the page's number and {total} the last number. Default "{n}". */
	format?: string;
	position?: NumberPosition;
	/** The number of the first numbered page. Default 1. */
	start?: number;
	/** Pad with zeros to this many digits, e.g. for Bates numbers. Default 0. */
	digits?: number;
	/** Swap left and right on even pages, for double-sided printing. */
	mirror?: boolean;
	font?: PdfFont;
	size?: number;
	margin?: number;
	/** "#rrggbb". Default black. */
	color?: string;
	/** Pages to number, e.g. "2-". Default: all. They are numbered in order from `start`. */
	pages?: string;
	outputPath?: string;
}

const HEX = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Stamp page numbers (or any header or footer text with {n} and {total}) on a PDF. */
export async function pdfPageNumbers(path: string, options: PageNumberOptions = {}): Promise<PdfWriteResult> {
	const { pages: list, outputPath, ...rest } = options;
	if (rest.color !== undefined && !HEX.test(rest.color)) throw new Error('Give the colour as #rrggbb.');
	const settings = { ...NUMBERING_DEFAULTS, ...defined(rest) } as NumberingOptions;
	const source = resolve(path);
	const bytes = readFile(source);
	const count = await pageCount(source, bytes);
	const selected = pageSet(list ?? '', count);
	const labels = planLabels(selected, settings);
	const numbered = await addPageNumbers(bytes, selected, settings);
	const output = writeNew(outputPath ?? siblingPath(source, '-numbered'), numbered, source);
	return result(source, output, count, bytes, numbered, describeLabels(labels, count));
}

// ---------------------------------------------------------------------------
// pdf_watermark

export interface WatermarkInput {
	text: string;
	font?: PdfFont;
	/** Font size in points; 0 (default) fits the page. */
	size?: number;
	/** "#rrggbb". Default red. */
	color?: string;
	/** 0–1. Default 0.3. */
	opacity?: number;
	/** Anticlockwise, in degrees. Default 45. */
	angle?: number;
	/** One mark in the middle of each page, or repeated across it. */
	layout?: 'center' | 'tile';
	/** Pages to mark, e.g. "1, 3-". Default: all. */
	pages?: string;
	outputPath?: string;
}

/** Stamp a text watermark across PDF pages. */
export async function pdfWatermark(path: string, options: WatermarkInput): Promise<PdfWriteResult> {
	const { pages: list, outputPath, ...rest } = options;
	if (rest.color !== undefined && !HEX.test(rest.color)) throw new Error('Give the colour as #rrggbb.');
	const settings = { ...WATERMARK_DEFAULTS, ...defined(rest) } as WatermarkOptions;
	checkWatermark(settings);
	const source = resolve(path);
	const bytes = readFile(source);
	const count = await pageCount(source, bytes);
	const selected = pageSet(list ?? '', count);
	const marked = await addWatermark(bytes, selected, settings);
	const output = writeNew(outputPath ?? siblingPath(source, '-watermarked'), marked, source);
	return result(source, output, count, bytes, marked, describeWatermark(settings.text, selected, count));
}

// ---------------------------------------------------------------------------
// pdf_to_text

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = () => (pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs'));

export interface PdfTextOptions {
	/** Pages to read, e.g. "1-3". Default: all. */
	pages?: string;
	/** Keep the PDF's line breaks (default), or join lines into paragraphs. */
	layout?: TextLayout;
	/** Between pages: a "--- Page 2 ---" marker (default), a blank line, a form feed or nothing. */
	pageBreak?: PageBreak;
	/** Write the whole text to this new file instead of returning it. */
	outputPath?: string;
	/** Most characters to return inline (default and maximum 200,000). */
	maxCharacters?: number;
}

export interface PdfTextResult {
	path: string;
	pages: number;
	/** Pages read that have no text at all: probably scanned images (OCR is not supported). */
	emptyPages: string;
	characters: number;
	summary: string;
	/** The text, unless it was written to `output`. */
	text?: string;
	/** True when `text` was cut at `maxCharacters`. */
	truncated?: boolean;
	output?: string;
}

/**
 * The text of a PDF as a viewer shows it, line by line, read with pdf.js's Node build. The PDF's
 * scripts are never run and nothing is fetched: character maps and fonts come from the pdfjs-dist
 * package on disk.
 */
export async function pdfToText(path: string, options: PdfTextOptions = {}): Promise<PdfTextResult> {
	const layout = options.layout ?? 'lines';
	const pageBreak = options.pageBreak ?? 'marker';
	const max = options.maxCharacters ?? MAX_TEXT_CHARACTERS;
	if (!Number.isInteger(max) || max < 1 || max > MAX_TEXT_CHARACTERS)
		throw new Error(`maxCharacters must be a whole number from 1 to ${MAX_TEXT_CHARACTERS}.`);
	const source = resolve(path);
	const bytes = readFile(source);
	const lib = await loadPdfJs();
	const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
	const task = lib.getDocument({
		data: bytes.slice(),
		cMapUrl: join(assets, 'cmaps') + '/',
		cMapPacked: true,
		standardFontDataUrl: join(assets, 'standard_fonts') + '/',
		useSystemFonts: false,
		disableFontFace: true,
		enableXfa: false,
		verbosity: lib.VerbosityLevel.ERRORS,
	});
	let doc;
	try {
		doc = await task.promise;
	} catch (err) {
		await task.destroy();
		const name = (err as { name?: string } | null)?.name;
		throw new Error(`${source}: ${name === 'PasswordException' ? PASSWORD_MESSAGE : INVALID_MESSAGE}`);
	}
	try {
		const list = pageSet(options.pages ?? '', doc.numPages);
		const texts: string[] = [];
		for (const index of list) {
			const page = await doc.getPage(index + 1);
			try {
				const viewport = page.getViewport({ scale: 1 });
				const content = await page.getTextContent();
				const items = content.items.filter((item) => 'str' in item) as TextItemLike[];
				texts.push(
					pageText(
						toRuns(items, (x, y) => viewport.convertToViewportPoint(x, y)),
						layout,
					),
				);
			} finally {
				page.cleanup();
			}
		}
		const text = joinPages(
			texts,
			list.map((i) => i + 1),
			pageBreak,
		);
		const empty = list.filter((_, k) => !texts[k]);
		const out: PdfTextResult = {
			path: source,
			pages: doc.numPages,
			emptyPages: empty.length ? describePages(empty) : '',
			characters: [...text].length,
			summary: `${describePages(list)} · ${describeText(text)}`,
		};
		if (options.outputPath) {
			out.output = writeNew(options.outputPath, text, source);
		} else {
			const chars = [...text];
			out.text = chars.length > max ? chars.slice(0, max).join('') : text;
			out.truncated = chars.length > max;
		}
		return out;
	} finally {
		await task.destroy();
	}
}
