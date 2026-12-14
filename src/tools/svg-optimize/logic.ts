/**
 * Pure logic for the SVG optimiser: options → SVGO configuration, running SVGO with readable
 * errors, and file naming. SVGO itself is passed in (its browser build, run in a worker on the
 * page and in Node by the tests), so the page's own script doesn't carry it.
 */
import type { Config, Output, PluginConfig } from 'svgo/browser';

/** SVGO's `optimize`. */
export type Optimize = (svg: string, config: Config) => Output;

export interface SvgOptions {
	/** Run SVGO again until the output stops shrinking. */
	multipass: boolean;
	/** Decimal places kept in numbers. */
	precision: number;
	removeMetadata: boolean;
	removeComments: boolean;
	/** Inkscape, Illustrator, Sketch… namespaced elements and attributes. */
	removeEditorData: boolean;
	/** Elements that are never drawn (display:none, zero size, opacity 0…). */
	removeHidden: boolean;
	/** Keep the viewBox even when width and height make it redundant (needed for CSS sizing). */
	keepViewBox: boolean;
	/** Prefix IDs and class names with the file's name, so several SVGs can be inlined in one page. */
	prefixIds: boolean;
	/** Drop width and height so the SVG scales to its container (keeps or adds a viewBox). */
	removeDimensions: boolean;
	/** Indent the output for reading. */
	pretty: boolean;
}

export const DEFAULTS: SvgOptions = {
	multipass: true,
	precision: 3,
	removeMetadata: true,
	removeComments: true,
	removeEditorData: true,
	removeHidden: true,
	keepViewBox: true,
	prefixIds: false,
	removeDimensions: false,
	pretty: false,
};

export const PRECISIONS = [0, 1, 2, 3, 4, 5, 6] as const;

/** SVGO's configuration for these options. `prefix` is used when `prefixIds` is on. */
export function svgoConfig(options: SvgOptions, prefix = 'svg'): Config {
	const overrides: Record<string, false> = {};
	if (!options.removeMetadata) overrides.removeMetadata = false;
	if (!options.removeComments) overrides.removeComments = false;
	if (!options.removeEditorData) overrides.removeEditorsNSData = false;
	if (!options.removeHidden) overrides.removeHiddenElems = false;

	const plugins: PluginConfig[] = [{ name: 'preset-default', params: { overrides } }];
	// removeDimensions needs the viewBox (it adds one from width and height), so it always keeps it.
	if (!options.keepViewBox && !options.removeDimensions) plugins.push('removeViewBox');
	if (options.removeDimensions) plugins.push('removeDimensions');
	if (options.prefixIds) plugins.push({ name: 'prefixIds', params: { prefix, delim: '-' } });

	return {
		multipass: options.multipass,
		floatPrecision: options.precision,
		plugins,
		js2svg: options.pretty ? { pretty: true, indent: 2, eol: 'lf', finalNewline: true } : { eol: 'lf' },
	};
}

/**
 * A prefix for a file's IDs made from its name ("Logo Dark.svg" → "logo-dark"), different from the
 * prefixes already `used` in the batch. IDs must start with a letter.
 */
export function idPrefix(name: string, used: ReadonlySet<string> = new Set()): string {
	let base = name
		.replace(/\.svgz?$/i, '')
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32)
		.replace(/-+$/, '');
	if (!/^[a-z]/.test(base)) base = `svg${base ? `-${base}` : ''}`;
	let prefix = base;
	for (let n = 2; used.has(prefix); n++) prefix = `${base}-${n}`;
	return prefix;
}

/** Decode a file's bytes as text: UTF-8 unless a byte order mark says UTF-16. */
export function decodeSvg(bytes: Uint8Array): string {
	if (bytes[0] === 0x1f && bytes[1] === 0x8b)
		throw new Error('This is a compressed SVG (.svgz). Unzip it first, then optimise the .svg file.');
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
	return new TextDecoder().decode(bytes);
}

/** Bytes of a string as UTF-8, which is what the optimised file is saved as. */
export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** The name of the root element, skipping the XML declaration, comments and a doctype. */
function rootName(svg: string): string | undefined {
	const stripped = svg
		.replace(/^﻿/, '')
		.replace(/<\?[\s\S]*?\?>/g, '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>/i, '');
	return /<\s*([A-Za-z_][\w.:-]*)/.exec(stripped)?.[1];
}

interface SvgoParserError extends Error {
	reason?: string;
	line?: number;
	column?: number;
}

/** Make sure the text is an SVG document before SVGO sees it (SVGO happily optimises any XML). */
export function checkSvg(svg: string): void {
	if (!svg.trim()) throw new Error('This file is empty.');
	const root = rootName(svg);
	if (!root) throw new Error("This isn't an SVG file: it has no XML elements.");
	if (root.replace(/^.*:/, '') !== 'svg')
		throw new Error(`This isn't an SVG file: its first element is <${root}>, not <svg>.`);
}

export interface Optimised {
	data: string;
	/** UTF-8 bytes before and after. */
	before: number;
	after: number;
}

/** Optimise one SVG. Throws readable errors for anything that isn't a well-formed SVG. */
export function optimizeSvg(
	optimize: Optimize,
	svg: string,
	options: SvgOptions,
	prefix?: string,
): Optimised {
	checkSvg(svg);
	let data: string;
	try {
		data = optimize(svg, svgoConfig(options, prefix)).data;
	} catch (error) {
		const parse = error as SvgoParserError;
		if (parse.name === 'SvgoParserError' && parse.line)
			throw new Error(
				`This SVG isn't valid XML: ${parse.reason} (line ${parse.line}, column ${parse.column}).`,
			);
		throw new Error(`SVGO couldn't optimise this SVG: ${parse.message}`);
	}
	if (!data.trim()) throw new Error('Nothing is left after optimising: this SVG has nothing to draw.');
	return { data, before: byteLength(svg), after: byteLength(data) };
}

/** Name for pasted code: "pasted.svg", then "pasted-2.svg"… */
export function pastedName(taken: readonly string[]): string {
	const lower = new Set(taken.map((name) => name.toLowerCase()));
	let name = 'pasted.svg';
	for (let n = 2; lower.has(name); n++) name = `pasted-${n}.svg`;
	return name;
}

/** The optimised file keeps the original name, with an .svg extension. */
export function outputName(name: string): string {
	return /\.svg$/i.test(name) ? name : `${name.replace(/\.svgz$/i, '')}.svg`;
}
