import { XMLParser } from 'fast-xml-parser';
import mermaid from 'mermaid';
import { describe, expect, it } from 'vitest';
import {
	blockedNote,
	checkLength,
	describeError,
	EXAMPLES,
	lineRange,
	MAX_PIXELS,
	MAX_SIDE,
	MAX_TEXT,
	mermaidConfig,
	parserLineMap,
	pngName,
	pngSize,
	resolveTheme,
	standaloneSvg,
	svgSize,
	type MermaidError,
} from './logic';
import { FRAME_CSP, frameDocument } from './sandbox';

/** Parse with the real Mermaid (in Node it can parse, though not draw) and return its error. */
async function mermaidError(text: string): Promise<MermaidError> {
	mermaid.initialize(mermaidConfig('default'));
	try {
		await mermaid.parse(text);
	} catch (error) {
		return error as MermaidError;
	}
	throw new Error('Expected a parse error');
}

describe('examples', () => {
	it('covers every diagram type the editor promises, each starting with its keyword', () => {
		const keywords = Object.values(EXAMPLES).map((e) => e.code.split(/\s/)[0]);
		expect(keywords).toEqual([
			'flowchart',
			'sequenceDiagram',
			'classDiagram',
			'stateDiagram-v2',
			'erDiagram',
			'gantt',
			'pie',
			'mindmap',
			'timeline',
			'gitGraph',
		]);
	});

	it('are valid Mermaid where Node can parse them', async () => {
		mermaid.initialize(mermaidConfig('default'));
		// The other types need a browser DOM even to parse; the browser tests draw all of them.
		for (const id of ['sequence', 'er'] as const) {
			await expect(mermaid.parse(EXAMPLES[id].code)).resolves.toMatchObject({
				diagramType: expect.any(String),
			});
		}
	});
});

describe('parserLineMap', () => {
	it('is the identity for plain text', () => {
		expect(parserLineMap('a\nb\nc')).toEqual([1, 2, 3]);
	});

	it('skips front matter, comment lines, directives and leading blank lines like Mermaid does', () => {
		const text = [
			'---', // 1
			'title: Demo', // 2
			'---', // 3
			'', // 4
			'%%{init: {"theme": "forest"}}%%', // 5
			'%% a comment', // 6
			'flowchart TD', // 7
			'  %% another comment', // 8
			'  A --> B', // 9
			'  B --> C', // 10
		].join('\n');
		expect(parserLineMap(text)).toEqual([7, 9, 10]);
	});

	it('counts lines of a multi-line directive and Windows line endings', () => {
		const text = 'graph TD\r\n%%{init: {\r\n  "theme": "dark"\r\n}}%%\r\nA --> B';
		// The directive's line breaks go with it; the end of its last line stays.
		expect(parserLineMap(text)).toEqual([1, 4, 5]);
	});

	it('keeps comment lines for the diagram types that parse them', () => {
		expect(parserLineMap('%% note\nfoo\n', 'eventmodeling')).toEqual([1, 2, 3]);
	});

	it('keeps positions after characters outside the Basic Multilingual Plane', () => {
		expect(parserLineMap('%% 🎉🎉\nflowchart TD\n  A[🎉] --> B\n  %% 🎉\n  B --> C')).toEqual([2, 3, 5]);
	});
});

describe('describeError', () => {
	it('reports the line as typed for a real flowchart error after front matter and comments', async () => {
		const text = [
			'---',
			'title: Shop',
			'---',
			'%% the plan',
			'flowchart TD',
			'  %% start',
			'  A --> B',
			'  B --> --> C', // line 8
		].join('\n');
		const error = await mermaidError(text);
		// Mermaid itself counts this as line 3 of what is left after its clean-up.
		expect(error.hash?.loc?.first_line).toBe(3);
		const described = describeError(error, text, 'flowchart-v2');
		expect(described).toMatchObject({ title: 'Syntax error on line 8', line: 8, column: 9 });
		expect(described.detail).toBe(
			'Found “-->” but expected AMP, COLON, PIPE, TESTSTR, DOWN, DEFAULT or 7 more.',
		);
		expect(text.split('\n')[described.line! - 1]!.slice(described.column! - 1)).toBe('--> C');
	});

	it('explains a missing message in a sequence diagram', async () => {
		const text = '\n\nsequenceDiagram\n  Alice->>Bob: Hi\n  Bob->>Alice Hello\n';
		const described = describeError(await mermaidError(text), text);
		expect(described.title).toBe('Syntax error on line 5');
		expect(described.detail).toBe('Found the end of the line but expected text.');
	});

	it('reads the positions of Langium parse errors (pie, git graph)', async () => {
		const pie = '%% chart\npie title Pets\n  "Dogs" : 386\n  Cats : x85\n';
		const described = describeError(await mermaidError(pie), pie, 'pie');
		expect(described.line).toBe(4);
		expect(described.title).toBe('Syntax error on line 4');
		expect(described.detail).toMatch(/^Line 4, column 3: Unexpected character “C”/);
		expect(described.detail).not.toMatch(/offset/);

		const git = 'gitGraph\n  commit\n\n  brunch dev\n';
		const gitError = describeError(await mermaidError(git), git, 'gitGraph');
		expect(gitError).toMatchObject({ title: 'Syntax error on line 4', line: 4, column: 3 });
		expect(gitError.detail).toContain('brunch');
	});

	it('names the first line when the diagram type is unknown', async () => {
		const text = '%% hello\n\nflowchat TD\n  A --> B';
		const described = describeError(await mermaidError(text), text);
		expect(described).toMatchObject({ title: 'Unknown diagram type on line 3', line: 3 });
		expect(described.detail).toContain('flowchart, sequenceDiagram');
	});

	it('passes other errors through without a line', () => {
		expect(describeError({ message: 'Error: Invalid date:2026-13-45' }, 'gantt')).toEqual({
			title: 'Mermaid could not draw this diagram',
			detail: 'Invalid date:2026-13-45',
		});
	});

	it('clamps an error at the end of the text to its last line', () => {
		const error: MermaidError = {
			message: "Parse error on line 4:\n...\n---^\nExpecting 'A', got 'EOF'",
			hash: { loc: { first_line: 4, first_column: 0 } },
		};
		expect(describeError(error, 'flowchart TD\n  A -->').line).toBe(2);
	});
});

describe('limits', () => {
	it('explains text over the length limit instead of drawing a stand-in diagram', () => {
		expect(checkLength('a'.repeat(MAX_TEXT))).toBeNull();
		expect(checkLength('a'.repeat(MAX_TEXT + 1))).toEqual({
			title: 'This diagram is too long',
			detail:
				'It has 50,001 characters; Mermaid draws diagrams of up to 50,000. Split it into smaller diagrams.',
		});
	});

	it('names the files the offline frame refused to load', () => {
		expect(
			blockedNote(['https://a.example/x.png', 'https://a.example/x.png', 'https://b.example/y.png']),
		).toBe(
			"Diagrams are drawn offline, so files from the web can't be loaded (https://a.example/x.png, https://b.example/y.png). Images can be embedded as data: URLs instead.",
		);
	});
});

describe('lineRange', () => {
	it('finds the offsets of a line', () => {
		const text = 'one\ntwo\nthree';
		expect(lineRange(text, 2)).toEqual({ start: 4, end: 7 });
		expect(text.slice(lineRange(text, 3).start, lineRange(text, 3).end)).toBe('three');
		expect(lineRange(text, 9)).toEqual({ start: 13, end: 13 });
	});
});

describe('export', () => {
	const mermaidSvg =
		'<svg id="diagram-1" width="100%" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" class="flowchart" style="max-width: 503.25px; background-color: white;" viewBox="-8 -8 503.25 470.5" role="graphics-document document"><style>#diagram-1{font-size:16px;}</style><g><rect width="10" height="10"/></g></svg>';

	it('reads the size from the viewBox', () => {
		expect(svgSize(mermaidSvg)).toEqual({ width: 503.25, height: 470.5 });
		expect(svgSize('<svg width="20" height="10"></svg>')).toEqual({ width: 20, height: 10 });
		expect(() => svgSize('<svg></svg>')).toThrow(/no size/);
		expect(() => svgSize('<div></div>')).toThrow(/did not return an SVG/);
	});

	it('gives the saved SVG a fixed size and keeps everything else', () => {
		const out = standaloneSvg(mermaidSvg);
		const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(out);
		expect(parsed.svg).toMatchObject({
			width: '503.25',
			height: '470.5',
			viewBox: '-8 -8 503.25 470.5',
			xmlns: 'http://www.w3.org/2000/svg',
			style: 'background-color: white',
			id: 'diagram-1',
		});
		expect(parsed.svg.style).not.toContain('max-width');
		expect(parsed.svg.g.rect).toEqual({ width: '10', height: '10' });
		expect(out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg')).toBe(true);
		// Saving twice changes nothing more.
		expect(standaloneSvg(out)).toBe(out);
		// A namespace is added if Mermaid ever leaves it out, and an empty style goes.
		expect(standaloneSvg('<svg style="max-width: 10px;" viewBox="0 0 10 5"></svg>')).toBe(
			'<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5" viewBox="0 0 10 5"></svg>',
		);
	});

	it('sizes PNGs at the chosen scale, within what browsers can draw', () => {
		expect(pngSize({ width: 503.25, height: 470.5 }, 2)).toEqual({
			width: 1006,
			height: 941,
			scale: 2,
			reduced: false,
		});
		const huge = pngSize({ width: 3000, height: 2000 }, 4);
		expect(huge.reduced).toBe(true);
		expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_PIXELS);
		expect(huge.width / huge.height).toBeCloseTo(1.5, 2);
		const long = pngSize({ width: 20_000, height: 100 }, 1);
		expect(long.width).toBeLessThanOrEqual(MAX_SIDE);
		expect(long).toMatchObject({ reduced: true });
		expect(pngSize({ width: 0.2, height: 0.2 }, 1)).toMatchObject({ width: 1, height: 1 });
		expect(() => pngSize({ width: 0, height: 10 }, 1)).toThrow();
		expect(pngName(1)).toBe('diagram.png');
		expect(pngName(4)).toBe('diagram@4x.png');
	});
});

describe('configuration', () => {
	it('keeps Mermaid strict, with SVG text labels that directives cannot turn back on', () => {
		const config = mermaidConfig('dark');
		expect(config).toMatchObject({
			securityLevel: 'strict',
			htmlLabels: false,
			theme: 'dark',
			startOnLoad: false,
		});
		expect(config.secure).toEqual(
			expect.arrayContaining(['securityLevel', 'htmlLabels', 'secure', 'maxTextSize']),
		);
	});

	it('follows the site theme unless a theme is chosen', () => {
		expect(resolveTheme('auto', false)).toBe('default');
		expect(resolveTheme('auto', true)).toBe('dark');
		expect(resolveTheme('forest', true)).toBe('forest');
		expect(resolveTheme('bogus', true)).toBe('dark');
	});

	it('runs Mermaid in a frame whose policy allows no requests at all', () => {
		const doc = frameDocument();
		expect(FRAME_CSP).toMatch(/^default-src 'none';/);
		expect(FRAME_CSP).not.toMatch(/unsafe-eval|https?:|\*|blob:|(?<!img-src )data:/);
		// The policy comes before any script so it applies to everything the frame runs.
		expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<script'));
		expect(doc).not.toMatch(/src=|href=/);
	});
});
