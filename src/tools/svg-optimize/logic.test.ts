import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { optimize } from 'svgo/browser';
import { describe, expect, it } from 'vitest';
import {
	byteLength,
	checkSvg,
	decodeSvg,
	DEFAULTS,
	idPrefix,
	optimizeSvg as optimizeWith,
	outputName,
	pastedName,
	svgoConfig,
	type SvgOptions,
} from './logic';

const optimizeSvg = (svg: string, options: SvgOptions, prefix?: string) =>
	optimizeWith(optimize, svg, options, prefix);
const opts = (changes: Partial<SvgOptions> = {}): SvgOptions => ({ ...DEFAULTS, ...changes });
const run = (svg: string, changes: Partial<SvgOptions> = {}, prefix?: string) =>
	optimizeSvg(svg, opts(changes), prefix).data;
const parse = (svg: string) =>
	new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', preserveOrder: false }).parse(svg);

/** A typical export from a design app: metadata, comments, editor data, hidden layers. */
const EDITOR_SVG = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<!--! Licence: CC-BY 4.0 -->
<svg
   xmlns:dc="http://purl.org/dc/elements/1.1/"
   xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns="http://www.w3.org/2000/svg"
   width="100" height="50" viewBox="0 0 100 50"
   inkscape:version="1.3" sodipodi:docname="logo.svg">
  <metadata id="metadata1"><rdf:RDF><dc:title>Logo</dc:title></rdf:RDF></metadata>
  <sodipodi:namedview id="base" pagecolor="#ffffff" inkscape:zoom="2.0"/>
  <defs>
    <linearGradient id="fade"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
    <clipPath id="clip"><rect width="50" height="50"/></clipPath>
  </defs>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1">
    <rect x="10.123456" y="5.987654" width="30.555555" height="20.444444" fill="url(#fade)" clip-path="url(#clip)"/>
    <circle cx="70.0001" cy="25" r="10" fill="#00ff00" class="dot"/>
    <circle cx="90" cy="25" r="5" fill="#00ff00" class="dot"/>
    <rect style="display:none" x="0" y="0" width="5" height="5" fill="red"/>
  </g>
  <style>.dot { stroke: #000; }</style>
</svg>
`;

describe('optimizeSvg', () => {
	it('shrinks a typical editor export to valid SVG that draws the same shapes', () => {
		const result = optimizeSvg(EDITOR_SVG, DEFAULTS);
		expect(result.before).toBe(byteLength(EDITOR_SVG));
		expect(result.after).toBe(byteLength(result.data));
		expect(result.after).toBeLessThan(result.before * 0.6);
		expect(XMLValidator.validate(result.data)).toBe(true);
		const svg = parse(result.data).svg;
		expect(svg.viewBox).toBe('0 0 100 50');
		expect(svg.width).toBe('100');
		// Gradient, clip path, the visible shapes and the class rule survive; editor data doesn't.
		expect(result.data).toMatch(/<linearGradient id="\w+"/);
		expect(result.data).toMatch(/clip-path="url\(#\w+\)"/);
		expect(result.data).toMatch(/fill="#0f0"/);
		expect(result.data).toContain('<style>.dot{stroke:#000}</style>');
		expect(result.data.match(/class="dot"/g)).toHaveLength(2);
		expect(result.data).not.toMatch(/inkscape|sodipodi|metadata|Created with|display:none/);
		// A comment marked "<!--!" (licences) is kept.
		expect(result.data.startsWith('<!--! Licence: CC-BY 4.0--><svg')).toBe(true);
	});

	it('rounds numbers to the chosen precision', () => {
		const svg =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M10.123456 20.987654L30.5 40.25"/></svg>';
		expect(run(svg, { precision: 0 })).toContain('<path d="m10 21 21 19"/>');
		expect(run(svg, { precision: 1 })).toContain('<path d="m10.1 21 20.4 19.3"/>');
		expect(run(svg, { precision: 3 })).toContain('<path d="M10.123 20.988 30.5 40.25"/>');
	});

	it('keeps metadata, comments, editor data and hidden elements when asked', () => {
		const kept = run(EDITOR_SVG, {
			removeMetadata: false,
			removeComments: false,
			removeEditorData: false,
			removeHidden: false,
		});
		expect(kept).toContain('<metadata');
		expect(kept).toContain('<!--Created with Inkscape');
		expect(kept).toMatch(/inkscape:label="Layer 1"/);
		expect(kept).toMatch(/display:none|display="none"/);
		// …and each option on its own.
		expect(run(EDITOR_SVG, { removeMetadata: false })).toContain('<metadata');
		expect(run(EDITOR_SVG, { removeMetadata: false })).not.toContain('Created with');
		expect(run(EDITOR_SVG, { removeComments: false })).toContain('Created with');
		expect(run(EDITOR_SVG, { removeEditorData: false })).toContain('sodipodi:namedview');
		expect(run(EDITOR_SVG, { removeHidden: false })).toMatch(/display/);
	});

	it('drops a redundant viewBox only when told not to keep it', () => {
		expect(parse(run(EDITOR_SVG, { keepViewBox: true })).svg.viewBox).toBe('0 0 100 50');
		const dropped = parse(run(EDITOR_SVG, { keepViewBox: false })).svg;
		expect(dropped.viewBox).toBeUndefined();
		expect(dropped).toMatchObject({ width: '100', height: '50' });
		// A viewBox that differs from the size is never redundant.
		const zoomed =
			'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 20 20"><circle r="5"/></svg>';
		expect(parse(run(zoomed, { keepViewBox: false })).svg.viewBox).toBe('0 0 20 20');
	});

	it('removes width and height, keeping or adding a viewBox, so the SVG scales', () => {
		const noBox =
			'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16"><rect width="24" height="16"/></svg>';
		const out = parse(run(noBox, { removeDimensions: true })).svg;
		expect(out).toMatchObject({ viewBox: '0 0 24 16' });
		expect(out.width).toBeUndefined();
		expect(out.height).toBeUndefined();
		// Even with "keep viewBox" off: without width and height the viewBox is all that sizes it.
		expect(parse(run(EDITOR_SVG, { removeDimensions: true, keepViewBox: false })).svg).toMatchObject({
			viewBox: '0 0 100 50',
		});
		expect(svgoConfig(opts({ removeDimensions: true, keepViewBox: false })).plugins).not.toContain(
			'removeViewBox',
		);
	});

	it('prefixes IDs, references and class names so several SVGs can share a page', () => {
		const a = run(EDITOR_SVG, { prefixIds: true }, 'logo');
		const b = run(EDITOR_SVG, { prefixIds: true }, 'icon');
		const ids = (svg: string) => [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
		const refs = (svg: string) => [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
		expect(ids(a).length).toBeGreaterThanOrEqual(2);
		expect(ids(a).every((id) => id!.startsWith('logo-'))).toBe(true);
		expect(ids(b).every((id) => id!.startsWith('icon-'))).toBe(true);
		// Every reference points at an ID in the same file, and the two files share none.
		for (const svg of [a, b]) expect(refs(svg).every((ref) => ids(svg).includes(ref))).toBe(true);
		expect(ids(a).some((id) => ids(b).includes(id))).toBe(false);
		expect(a).toContain('.logo-dot{');
		expect(a).toContain('class="logo-dot"');
		// Off by default.
		expect(run(EDITOR_SVG)).not.toContain('logo-');
	});

	it('pretty-prints on request', () => {
		const compact = run(EDITOR_SVG);
		const pretty = run(EDITOR_SVG, { pretty: true });
		expect(compact.split('\n')).toHaveLength(1);
		expect(pretty.split('\n').length).toBeGreaterThan(8);
		expect(pretty).toMatch(/\n {2}<defs>/);
		expect(pretty.endsWith('\n')).toBe(true);
		expect(parse(pretty)).toEqual(parse(compact));
	});

	it('gains from multipass on files that need a second pass', () => {
		// Merging the paths leaves a group with one child, which only a second pass collapses.
		const nested =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g fill="red"><g fill="red"><g><path d="M0 0h1v1H0z" fill="red"/><path d="M2 2h1v1H2z" fill="red"/></g></g></g></svg>';
		expect(run(nested, { multipass: false })).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g fill="red"><path d="M0 0h1v1H0zM2 2h1v1H2z"/></g></svg>',
		);
		expect(run(nested, { multipass: true })).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path fill="red" d="M0 0h1v1H0zm2 2h1v1H2z"/></svg>',
		);
	});
});

describe('bad input', () => {
	it('explains invalid XML with its position', () => {
		expect(() => optimizeSvg('<svg xmlns="http://www.w3.org/2000/svg">\n  <g>\n</svg>', DEFAULTS)).toThrow(
			"This SVG isn't valid XML: Unexpected close tag (line 3, column 6).",
		);
		expect(() => optimizeSvg('<svg><rect width="1" height=1/></svg>', DEFAULTS)).toThrow(/isn't valid XML/);
	});

	it('refuses things that are not SVG', () => {
		expect(() => checkSvg('')).toThrow('This file is empty.');
		expect(() => checkSvg('   \n')).toThrow('This file is empty.');
		expect(() => checkSvg('hello')).toThrow(/no XML elements/);
		expect(() => checkSvg('<?xml version="1.0"?><!-- svg --><html><body/></html>')).toThrow(
			"This isn't an SVG file: its first element is <html>, not <svg>.",
		);
		expect(() =>
			checkSvg('﻿<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">\n<svg/>'),
		).not.toThrow();
		expect(() => checkSvg('<svg:svg xmlns:svg="http://www.w3.org/2000/svg"/>')).not.toThrow();
	});

	it('optimises an SVG with nothing to draw down to an empty <svg>', () => {
		expect(() =>
			optimizeSvg(
				'<svg xmlns="http://www.w3.org/2000/svg"><g style="display:none"><rect/></g></svg>',
				DEFAULTS,
			),
		).not.toThrow();
		expect(optimizeSvg('<svg xmlns="http://www.w3.org/2000/svg"/>', DEFAULTS).data).toBe(
			'<svg xmlns="http://www.w3.org/2000/svg"/>',
		);
	});

	it('reads UTF-16 files and refuses compressed ones', () => {
		const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Café ✓</title></svg>';
		const utf16 = new Uint8Array([
			0xff,
			0xfe,
			...new Uint8Array(new Uint16Array([...svg].map((c) => c.charCodeAt(0))).buffer),
		]);
		expect(decodeSvg(utf16)).toBe(svg);
		expect(decodeSvg(new TextEncoder().encode(svg))).toBe(svg);
		expect(() => decodeSvg(new Uint8Array([0x1f, 0x8b, 8, 0]))).toThrow(/compressed SVG/);
	});
});

describe('large files', () => {
	it('optimises a 700 KB drawing with thousands of shapes, keeping every shape', () => {
		const shapes = Array.from(
			{ length: 8000 },
			(_, i) =>
				`<path d="M${(i * 1.123456).toFixed(6)} ${(i * 2.987654).toFixed(6)}L${(i + 10.5555).toFixed(4)} ${(i + 20.4444).toFixed(4)}" fill="#${((i * 2654435761) % 16777216).toString(16).padStart(6, '0')}" stroke="none"/>`,
		);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10000 30000">\n${shapes.join('\n')}\n</svg>`;
		expect(svg.length).toBeGreaterThan(650_000);
		const started = Date.now();
		const result = optimizeSvg(svg, opts({ multipass: false }));
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(result.after).toBeLessThan(result.before * 0.8);
		expect(XMLValidator.validate(result.data)).toBe(true);
		expect(parse(result.data).svg.path).toHaveLength(8000);
	});

	it('copes with long path data and multi-byte text', () => {
		let d = 'M0 0';
		for (let i = 0; i < 20_000; i++) d += `L${(i * 0.123456).toFixed(6)} ${(Math.sin(i) * 100).toFixed(6)}`;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2500 200"><title>Sinus ∿ – ünïcödé</title><path d="${d}"/></svg>`;
		const result = optimizeSvg(svg, opts({ multipass: false, precision: 2 }));
		expect(result.after).toBeLessThan(result.before / 2);
		expect(result.data).toContain('<title>Sinus ∿ – ünïcödé</title>');
		expect(result.before).toBe(new TextEncoder().encode(svg).length);
	});
});

describe('names', () => {
	it('makes ID prefixes from file names, unique within a batch', () => {
		expect(idPrefix('Logo Dark.svg')).toBe('logo-dark');
		expect(idPrefix('Café_ïcon (1).SVG')).toBe('cafe-icon-1');
		expect(idPrefix('2024 chart.svg')).toBe('svg-2024-chart');
		expect(idPrefix('✓.svg')).toBe('svg');
		expect(idPrefix('logo.svg', new Set(['logo', 'logo-2']))).toBe('logo-3');
		expect(idPrefix('a'.repeat(50))).toHaveLength(32);
	});

	it('names pasted code and outputs', () => {
		expect(pastedName([])).toBe('pasted.svg');
		expect(pastedName(['Pasted.svg', 'pasted-2.svg'])).toBe('pasted-3.svg');
		expect(outputName('logo.svg')).toBe('logo.svg');
		expect(outputName('logo.SVG')).toBe('logo.SVG');
		expect(outputName('logo')).toBe('logo.svg');
	});
});
