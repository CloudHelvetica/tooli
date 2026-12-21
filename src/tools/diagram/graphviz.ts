/** Pure logic for Graphviz diagrams: telling DOT from Mermaid, examples, options and errors. */
import type { DiagramError, Example } from './logic';

export type Language = 'mermaid' | 'dot';

/**
 * Which language the text is in, from how it starts. DOT opens with `graph {` or `digraph {`,
 * perhaps named; Mermaid's `graph TD` never has the bracket. Null when there is no text yet.
 */
export function detectLanguage(text: string): Language | null {
	const start = text.replace(/^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|#[^\n]*(?:\n|$))+/, '');
	if (!start) return null;
	if (/^(?:strict|digraph)\b/i.test(start)) return 'dot';
	if (/^graph\s*(?:"(?:\\.|[^"\\])*"|[\w.\u0080-\uffff-]+)?\s*\{/i.test(start)) return 'dot';
	return 'mermaid';
}

/** Graphviz's layout engines, in the words of what they are good for. */
export const ENGINES = {
	dot: 'Layers (dot)',
	neato: 'Springs (neato)',
	fdp: 'Forces (fdp)',
	sfdp: 'Forces, large graphs (sfdp)',
	circo: 'Circles (circo)',
	twopi: 'Rings (twopi)',
	osage: 'Packed clusters (osage)',
	patchwork: 'Tree map (patchwork)',
} as const;

export type Engine = keyof typeof ENGINES;

export const DOT_EXAMPLES = {
	'dot-directed': {
		label: 'Graphviz: directed graph',
		code: `digraph pipeline {
    rankdir=LR
    node [shape=box, style=rounded]

    commit -> build -> test
    test -> deploy [label="pass"]
    test -> commit [label="fail", style=dashed]
}`,
	},
	'dot-clusters': {
		label: 'Graphviz: clusters',
		code: `digraph system {
    node [shape=box]

    subgraph cluster_web {
        label="Web"
        page -> worker
    }
    subgraph cluster_data {
        label="Data"
        cache [shape=cylinder]
        database [shape=cylinder]
    }
    worker -> cache
    worker -> database
}`,
	},
	'dot-records': {
		label: 'Graphviz: data structure',
		code: `digraph structs {
    node [shape=record]
    list [label="<a> head|<b> tail"]
    first [label="{value|<n> next}"]
    second [label="{value|<n> next}"]

    list:a -> first
    first:n -> second
    list:b -> second
}`,
	},
	'dot-undirected': {
		label: 'Graphviz: network',
		code: `graph network {
    router [shape=diamond]
    router -- laptop
    router -- phone
    router -- printer
    router -- switch
    switch -- server
    switch -- storage
}`,
	},
} satisfies Record<string, Example>;

const DARK_INK = '#e4e4ec';
const DARK_LINE = '#9a9ab0';

/** Defaults the diagram's own attributes override: a see-through background, and light ink in dark mode. */
export function dotAttributes(dark: boolean) {
	const font = { fontname: 'Helvetica,Arial,sans-serif' };
	if (!dark) return { graph: { ...font, bgcolor: 'transparent' }, node: font, edge: font };
	const ink = { ...font, color: DARK_LINE, fontcolor: DARK_INK };
	return { graph: { ...ink, bgcolor: 'transparent' }, node: ink, edge: ink };
}

/** Graphviz errors name the line as typed: "syntax error in line 3 near '}'". */
export function describeDotError(messages: string[], text: string): DiagramError {
	const message = messages.find((m) => /syntax error/i.test(m)) ?? messages[0] ?? '';
	const match = /syntax error in line (\d+)(?:\s+near '([\s\S]*)')?([\s\S]*)/i.exec(message);
	if (!match)
		return {
			title: 'Graphviz could not draw this diagram',
			detail: message.trim() || 'It gave no reason.',
		};
	const lines = text.split('\n').length;
	const line = Math.min(Number(match[1]), lines);
	const near = match[2];
	const scanning = /scanning an? ([\w ]*?)string/i.exec(match[3] ?? '');
	const detail = scanning
		? `This ${scanning[1] ?? ''}text is never closed. Check for a missing ${/html/i.test(scanning[1] ?? '') ? '>' : 'quote'}.`
		: near
			? `Found “${near}” where it doesn't belong. Check this line and the end of the one before.`
			: 'The diagram ends too early. Check for a missing }.';
	return { title: `Syntax error on line ${line}`, detail, line };
}

/** Links Graphviz copies from URL and href attributes: keep only those safe to click in a saved SVG. */
export function safeLinks(svg: string): string {
	return svg.replace(/\s(?:xlink:)?href="([^"]*)"/g, (whole, target: string) =>
		/^(?:https?:\/\/|mailto:|#|data:image\/)/i.test(target) ? whole : '',
	);
}
