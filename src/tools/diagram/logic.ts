/**
 * Pure logic for the Mermaid diagram editor: examples, the Mermaid configuration, readable parse
 * errors with the line numbers of the text as typed, and the sizes used to export SVG and PNG.
 * Mermaid itself runs in a sandboxed frame (see sandbox.ts); nothing here touches the DOM.
 */
import type { MermaidConfig } from 'mermaid';

// ----- Examples -----

export interface Example {
	label: string;
	code: string;
}

export const EXAMPLES = {
	flowchart: {
		label: 'Flowchart',
		code: `flowchart TD
    open([Open a file]) --> local{Runs in the browser?}
    local -->|Yes| done[Nothing is uploaded]
    local -->|No| ask[Ask before using the network]
    ask --> done
    done --> save[(Save the result)]`,
	},
	sequence: {
		label: 'Sequence diagram',
		code: `sequenceDiagram
    autonumber
    actor User
    participant Page
    participant Worker
    User->>Page: Drop a file
    Page->>Worker: Process it
    activate Worker
    Worker-->>Page: Result
    deactivate Worker
    Page-->>User: Download
    Note over Page,Worker: Nothing leaves the device`,
	},
	class: {
		label: 'Class diagram',
		code: `classDiagram
    class Shape {
        <<abstract>>
        +String name
        +area() double
    }
    class Circle {
        +double radius
        +area() double
    }
    class Square {
        +double side
        +area() double
    }
    Shape <|-- Circle
    Shape <|-- Square`,
	},
	state: {
		label: 'State diagram',
		code: `stateDiagram-v2
    [*] --> Draft
    Draft --> Review : submit
    Review --> Draft : request changes
    Review --> Published : approve
    Published --> Archived : retire
    Archived --> [*]`,
	},
	er: {
		label: 'Entity relationship',
		code: `erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    PRODUCT ||--o{ LINE_ITEM : "ordered in"
    CUSTOMER {
        int id PK
        string name
        string email
    }
    ORDER {
        int id PK
        int customer_id FK
        date placed_on
    }`,
	},
	gantt: {
		label: 'Gantt chart',
		code: `gantt
    title Website launch
    dateFormat YYYY-MM-DD
    section Design
        Wireframes    :done, d1, 2026-01-05, 5d
        Visual design :active, d2, after d1, 7d
    section Build
        Front end     :b1, after d2, 10d
        Testing       :b2, after b1, 5d
    section Launch
        Go live       :milestone, after b2, 0d`,
	},
	pie: {
		label: 'Pie chart',
		code: `pie showData
    title Where the time goes
    "Meetings" : 12
    "Writing code" : 18
    "Reviews" : 6
    "Email" : 4`,
	},
	mindmap: {
		label: 'Mind map',
		code: `mindmap
  root((Tooli))
    PDF
      Merge
      Compress
    Images
      Convert
      Redact
    Text
      Diff
      Regex`,
	},
	timeline: {
		label: 'Timeline',
		code: `timeline
    title A short history of the web
    1991 : First website
    1995 : JavaScript
    2008 : Chrome
    2015 : Service workers`,
	},
	git: {
		label: 'Git graph',
		code: `gitGraph
    commit
    commit
    branch feature
    checkout feature
    commit
    commit
    checkout main
    merge feature
    commit`,
	},
} satisfies Record<string, Example>;

export type ExampleId = keyof typeof EXAMPLES;

// ----- Mermaid configuration -----

export const THEMES = {
	auto: 'Match the site',
	default: 'Default',
	neutral: 'Neutral',
	forest: 'Forest',
	base: 'Base',
	dark: 'Dark',
} as const;

export type ThemeChoice = keyof typeof THEMES;
export type MermaidTheme = Exclude<ThemeChoice, 'auto'>;

/** The Mermaid theme to draw with: "Match the site" follows the site's light or dark mode. */
export function resolveTheme(choice: string, siteIsDark: boolean): MermaidTheme {
	if (choice in THEMES && choice !== 'auto') return choice as MermaidTheme;
	return siteIsDark ? 'dark' : 'default';
}

export const isDarkTheme = (theme: MermaidTheme): boolean => theme === 'dark';

/** Mermaid's limit on the length of a diagram's text. */
export const MAX_TEXT = 50_000;

/**
 * Settings for `mermaid.initialize`. `strict` sanitises labels and turns off click callbacks;
 * labels are drawn as SVG text rather than HTML so the image is self-contained and can be
 * drawn onto a canvas for PNG export. Directives in the diagram (`%%{init: …}%%`) can't
 * change the keys listed in `secure`.
 */
export function mermaidConfig(theme: MermaidTheme): MermaidConfig {
	return {
		startOnLoad: false,
		securityLevel: 'strict',
		theme,
		htmlLabels: false,
		suppressErrorRendering: true,
		maxTextSize: MAX_TEXT,
		secure: [
			'secure',
			'securityLevel',
			'startOnLoad',
			'maxTextSize',
			'suppressErrorRendering',
			'maxEdges',
			'htmlLabels',
		],
	};
}

// ----- Errors with the line numbers of the text as typed -----

/** What the sandbox reports about an error thrown by Mermaid. */
export interface MermaidError {
	name?: string;
	message: string;
	/** Jison parsers (flowchart, sequence…) attach this. */
	hash?: {
		loc?: { first_line: number; first_column: number };
		token?: string;
		text?: string;
		expected?: string[];
	};
}

export interface DiagramError {
	/** One-line summary, e.g. "Syntax error on line 3". */
	title: string;
	/** What went wrong, in Mermaid's words, without its own (shifted) line numbers. */
	detail: string;
	/** 1-based line in the editor, when known. */
	line?: number;
	/** 1-based column, when known. */
	column?: number;
}

/** Mermaid's directive pattern (`%%{init: …}%%`), as used by its preprocessor. */
const DIRECTIVE = /%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi;
const COMMENT_LINE = /^\s*%%(?!{)[^\n]+\n?/gm;
/** Front matter as Mermaid finds it: up to the first closing fence, and the blank lines after it. */
const FRONT_MATTER = /^([ \t]*)---[ \t]*\n[\s\S]*?\n\1---(?:[ \t]*\n)+/;

/** Diagram types whose parsers see comments, so their line numbers include comment lines. */
const KEEPS_COMMENTS = new Set(['eventmodeling', 'agentflow']);

/**
 * Repeat the clean-up Mermaid does before parsing — it removes front matter, directives and
 * comment lines and trims leading blank lines — remembering the line each character came from.
 */
function preprocess(text: string, diagramType?: string): { source: string; origin: number[] } {
	let source = text.replace(/\r\n?/g, '\n');
	let origin: number[] = [];
	let line = 1;
	for (let i = 0; i < source.length; i++) {
		origin.push(line);
		if (source[i] === '\n') line++;
	}
	origin.push(line); // the end of the text

	const remove = (pattern: RegExp) => {
		let kept = '';
		const keptOrigin: number[] = [];
		let last = 0;
		const keep = (from: number, to: number) => {
			kept += source.slice(from, to);
			for (let i = from; i < to; i++) keptOrigin.push(origin[i]!);
		};
		for (const match of source.matchAll(pattern)) {
			keep(last, match.index);
			last = match.index + match[0].length;
		}
		keep(last, source.length);
		keptOrigin.push(origin[source.length]!);
		source = kept;
		origin = keptOrigin;
	};

	// `^` without the m flag only matches at the very start.
	remove(new RegExp(FRONT_MATTER.source, 'g'));
	remove(new RegExp(DIRECTIVE.source, 'gi'));
	if (!KEEPS_COMMENTS.has(diagramType ?? '')) {
		remove(new RegExp(COMMENT_LINE.source, 'gm'));
		remove(/^\s+/g);
	}
	return { source, origin };
}

/**
 * Mermaid's errors count the lines of its cleaned-up text. Returns, for each line its parser sees
 * (index 0 = its line 1), the line number in the text as typed.
 */
export function parserLineMap(text: string, diagramType?: string): number[] {
	const { source, origin } = preprocess(text, diagramType);
	const lines = [origin[0]!];
	for (let i = 0; i < source.length; i++) if (source[i] === '\n') lines.push(origin[i + 1]!);
	return lines;
}

/**
 * The 1-based column of a jison parse error. Its message shows the text around the error with
 * line breaks removed and a caret where the unexpected token starts:
 * "...D  A --> B  B --> --> C\n---------------------^". Find that spot in the parser's line.
 */
function jisonColumn(message: string, source: string, parserLine: number): number | undefined {
	const [, snippet = '', marker = ''] = message.split('\n');
	const caret = marker.indexOf('^');
	if (caret < 0 || !/^-*\^$/.test(marker)) return undefined;
	const before = snippet.slice(0, caret).replace(/^\.\.\./, '');
	const after = snippet.slice(caret).replace(/\.\.\.$/, '');
	let lineStart = 0;
	for (let n = 1; n < parserLine && lineStart !== -1; n++) {
		const next = source.indexOf('\n', lineStart);
		lineStart = next === -1 ? -1 : next + 1;
	}
	if (lineStart === -1) return undefined;
	const lineEnd = source.indexOf('\n', lineStart) === -1 ? source.length : source.indexOf('\n', lineStart);
	const flat = (s: string) => s.replace(/\n/g, '');
	for (let at = lineStart; at <= lineEnd; at++) {
		if (
			flat(source.slice(Math.max(0, at - 40), at)).endsWith(before) &&
			flat(source.slice(at)).startsWith(after)
		)
			return at - lineStart + 1;
	}
	return undefined;
}

/** The editor line for a line number in Mermaid's error (clamped to the text). */
function editorLine(map: number[], parserLine: number): number {
	return map[Math.min(Math.max(parserLine, 1), map.length) - 1]!;
}

const KEYWORDS =
	'flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, pie, mindmap, timeline or gitGraph';

/** Readable names for the parser tokens that aren't text you typed. */
const TOKEN_NAMES: Record<string, string> = {
	NEWLINE: 'the end of the line',
	EOF: 'the end of the diagram',
	SPACE: 'a space',
	TXT: 'text',
};

const tokenName = (token: string) => TOKEN_NAMES[token] ?? token;

/** Tidy a jison token list such as `'AMP', 'COLON'` into "AMP, COLON or TXT", keeping it short. */
function tokens(list: string[]): string {
	const names = [...new Set(list.map((t) => tokenName(t.replace(/^'|'$/g, ''))))];
	if (names.length > 8) return `${names.slice(0, 6).join(', ')} or ${names.length - 6} more`;
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names.join('');
}

/** First line that isn't blank, a comment, a directive or front matter: where the diagram type goes. */
function firstContentLine(text: string): number {
	return parserLineMap(text)[0] ?? 1;
}

/**
 * Turn an error from Mermaid into a message for the editor, with line numbers that match the text
 * as typed (Mermaid's own count lines after stripping comments and front matter).
 */
export function describeError(error: MermaidError, text: string, diagramType?: string): DiagramError {
	const message = String(error.message ?? '').trim();
	const map = parserLineMap(text, diagramType);
	const { source } = preprocess(text, diagramType);

	// Jison parsers: "Parse error on line 3:\n…snippet…\n---^\nExpecting 'A', 'B', got 'C'".
	const loc = error.hash?.loc;
	if (loc && /^Parse error on line \d+/.test(message)) {
		const line = editorLine(map, loc.first_line);
		const expecting = /Expecting (.+), got '([^']+)'/.exec(message);
		const found = error.hash?.text?.trim();
		const detail = expecting
			? `Found ${found ? `“${found}”` : tokenName(expecting[2]!)} but expected ${tokens(expecting[1]!.split(/,\s*/))}.`
			: message.split('\n').at(-1)!;
		const column = jisonColumn(message, source, loc.first_line);
		return { title: `Syntax error on line ${line}`, detail, line, ...(column ? { column } : {}) };
	}

	// Lexer error messages from jison-based parsers: "Lexical error on line 2. Unrecognized text."
	const lexical = /^Lexical error on line (\d+)\.\s*(.*?)(?:\n|$)/.exec(message);
	if (lexical) {
		const line = editorLine(map, Number(lexical[1]));
		return { title: `Syntax error on line ${line}`, detail: lexical[2] || 'Unrecognised text.', line };
	}

	// Langium parsers (pie, git graph…): "Parsing failed: Lexer error on line 3, column 3: …".
	const positioned = [
		...message.matchAll(
			/(Lexer|Parse) error on line (\d+), column (\d+): ([\s\S]*?)(?=(?:Lexer|Parse) error on line|$)/g,
		),
	];
	if (positioned.length) {
		const [first] = positioned;
		const line = editorLine(map, Number(first![2]));
		const details = positioned.map((m) => {
			const at = editorLine(map, Number(m[2]));
			const what = m[4]!
				.replace(/\s+at offset: \d+, skipped \d+ characters?\./, '')
				.replace(/unexpected character: ->(.*?)<-/, 'unexpected character “$1”')
				.replace(/Expecting token of type 'EOF'/, 'Expected the end of the line')
				.replace(/\s+/g, ' ')
				.trim()
				.replace(/^./, (c) => c.toUpperCase());
			return positioned.length > 1 ? `Line ${at}, column ${m[3]}: ${what}` : what;
		});
		return {
			title: `Syntax error on line ${line}`,
			detail: details.join(' '),
			line,
			column: Number(first![3]),
		};
	}

	if (error.name === 'UnknownDiagramError' || /^No diagram type detected/.test(message)) {
		const line = firstContentLine(text);
		return {
			title: `Unknown diagram type on line ${line}`,
			detail: `Start the diagram with its type, such as ${KEYWORDS}.`,
			line,
		};
	}

	const fallback = message.replace(/^Error:\s*/, '') || 'Mermaid could not draw this diagram.';
	return { title: 'Mermaid could not draw this diagram', detail: fallback };
}

/** Mermaid draws a stand-in diagram for text over its limit: explain that instead. */
export function checkLength(text: string): DiagramError | null {
	if (text.length <= MAX_TEXT) return null;
	const count = (n: number) => n.toLocaleString('en-GB');
	return {
		title: 'This diagram is too long',
		detail: `It has ${count(text.length)} characters; Mermaid draws diagrams of up to ${count(MAX_TEXT)}. Split it into smaller diagrams.`,
	};
}

/** The sandbox has no network access, so a diagram that links images from the web can't load them. */
export function blockedNote(urls: string[]): string {
	const shown = [...new Set(urls)].slice(0, 3).join(', ');
	return `Diagrams are drawn offline, so files from the web can't be loaded (${shown}). Images can be embedded as data: URLs instead.`;
}

/** Character offsets of a 1-based line, to select it in the editor. */
export function lineRange(text: string, line: number): { start: number; end: number } {
	let start = 0;
	for (let n = 1; n < line; n++) {
		const next = text.indexOf('\n', start);
		if (next === -1) return { start: text.length, end: text.length };
		start = next + 1;
	}
	const end = text.indexOf('\n', start);
	return { start, end: end === -1 ? text.length : end };
}

// ----- Export -----

export interface Size {
	width: number;
	height: number;
}

/** The root `<svg …>` start tag of an SVG document. */
function rootTag(svg: string): RegExpExecArray {
	const match = /<svg\b[^>]*>/i.exec(svg);
	if (!match) throw new Error('Mermaid did not return an SVG image.');
	return match;
}

function attribute(tag: string, name: string): string | undefined {
	const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
	return match ? (match[2] ?? match[3]) : undefined;
}

/** The size Mermaid drew the diagram at, from its viewBox (Mermaid's width is "100%"). */
export function svgSize(svg: string): Size {
	const tag = rootTag(svg)[0];
	const box = attribute(tag, 'viewBox')
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (box && box.length === 4 && box[2]! > 0 && box[3]! > 0) return { width: box[2]!, height: box[3]! };
	const width = parseFloat(attribute(tag, 'width') ?? '');
	const height = parseFloat(attribute(tag, 'height') ?? '');
	if (width > 0 && height > 0) return { width, height };
	throw new Error('The diagram has no size.');
}

const round = (n: number) => String(Math.round(n * 100) / 100);

/**
 * A standalone copy of Mermaid's SVG for saving: a fixed width and height instead of
 * `width="100%"` and a `max-width` style, so it opens at its real size in other apps.
 */
export function standaloneSvg(svg: string): string {
	const match = rootTag(svg);
	const { width, height } = svgSize(svg);
	let tag = match[0]
		.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '')
		.replace(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/i, (_, __, double?: string, single?: string) => {
			const rest = (double ?? single ?? '')
				.split(';')
				.filter((rule) => rule.trim() && !/^\s*max-width\s*:/i.test(rule))
				.join(';')
				.trim();
			return rest ? ` style="${rest}"` : '';
		});
	tag = tag.replace(/^<svg\b/i, `<svg width="${round(width)}" height="${round(height)}"`);
	if (!/\sxmlns\s*=/.test(tag)) tag = tag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
	const start = svg.slice(match.index).trimStart();
	return `<?xml version="1.0" encoding="UTF-8"?>\n${tag}${start.slice(match[0].length)}`;
}

/** The scales offered for PNG export. */
export const SCALES = [1, 2, 4] as const;

/** Largest canvas every current browser can encode (Safari on iOS allows 16.7 million pixels). */
export const MAX_PIXELS = 4096 * 4096;
export const MAX_SIDE = 16_384;

/**
 * Pixel size of a PNG export at `scale`, reduced when needed to stay within what browsers can
 * draw. Returns the scale actually used.
 */
export function pngSize(size: Size, scale: number): Size & { scale: number; reduced: boolean } {
	if (!(size.width > 0 && size.height > 0)) throw new Error('The diagram has no size.');
	let used = scale;
	used = Math.min(used, MAX_SIDE / size.width, MAX_SIDE / size.height);
	used = Math.min(used, Math.sqrt(MAX_PIXELS / (size.width * size.height)));
	const width = Math.max(1, Math.floor(size.width * used));
	const height = Math.max(1, Math.floor(size.height * used));
	return { width, height, scale: used, reduced: used < scale };
}

export const BACKGROUNDS = {
	transparent: { label: 'Transparent', color: null },
	white: { label: 'White', color: '#ffffff' },
	dark: { label: 'Dark', color: '#16161d' },
} as const;

export type Background = keyof typeof BACKGROUNDS;

/** File name for a PNG export, e.g. "diagram@2x.png". */
export function pngName(scale: number): string {
	return scale === 1 ? 'diagram.png' : `diagram@${scale}x.png`;
}
