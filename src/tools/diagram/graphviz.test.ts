import { instance } from '@viz-js/viz';
import { describe, expect, it } from 'vitest';
import {
	describeDotError,
	detectLanguage,
	DOT_EXAMPLES,
	dotAttributes,
	ENGINES,
	safeLinks,
	type Engine,
} from './graphviz';
import { EXAMPLES, standaloneSvg, svgSize } from './logic';

const viz = await instance();
const draw = (text: string, engine: Engine = 'dot') => viz.render(text, { format: 'svg', engine });
const errorOf = (text: string) =>
	describeDotError(
		draw(text).errors.map((e) => e.message),
		text,
	);

describe('detectLanguage', () => {
	it('tells every example apart', () => {
		for (const { code } of Object.values(EXAMPLES)) expect(detectLanguage(code)).toBe('mermaid');
		for (const { code } of Object.values(DOT_EXAMPLES)) expect(detectLanguage(code)).toBe('dot');
	});

	it('reads past comments, names and strict', () => {
		expect(detectLanguage('// hi\n/* a\nb */\n# x\nstrict graph "a \\" b" {')).toBe('dot');
		expect(detectLanguage('graph{a--b}')).toBe('dot');
		expect(detectLanguage('graph TD\n  A{Choice} --> B')).toBe('mermaid');
		expect(detectLanguage('graph LR; A-->B{x}')).toBe('mermaid');
		expect(detectLanguage('%% note\nflowchart TD')).toBe('mermaid');
		expect(detectLanguage('  \n')).toBeNull();
	});
});

describe('drawing', () => {
	it('draws every example with every layout, ready to export', () => {
		for (const { code } of Object.values(DOT_EXAMPLES)) {
			for (const engine of Object.keys(ENGINES) as Engine[]) {
				const result = draw(code, engine);
				expect(result.status).toBe('success');
				const svg = standaloneSvg(safeLinks(result.output!));
				expect(svgSize(svg).width).toBeGreaterThan(10);
				expect(svg).not.toContain('<!DOCTYPE');
			}
		}
	});

	it('uses light ink in dark mode unless the diagram sets its own', () => {
		const { graph, node, edge } = dotAttributes(true);
		const options = { format: 'svg', graphAttributes: graph, nodeAttributes: node, edgeAttributes: edge };
		const svg = viz.renderString('digraph { a -> b; b [color=red] }', options);
		expect(svg).toContain('#e4e4ec');
		expect(svg).toContain('stroke="red"');
		expect(svg).not.toContain('fill="white"');
	});
});

describe('describeDotError', () => {
	it('names the line', () => {
		expect(errorOf('digraph {\n a -> \n}')).toMatchObject({ title: 'Syntax error on line 3', line: 3 });
		expect(errorOf('graph {\n a -> b }').detail).toContain('“->”');
		expect(errorOf('digraph { a -> b').detail).toMatch(/missing }/);
		expect(errorOf('digraph { b [label=<<b>hi]; }').detail).toBe(
			'This HTML text is never closed. Check for a missing >.',
		);
		expect(describeDotError(['too slow'], 'x')).toEqual({
			title: 'Graphviz could not draw this diagram',
			detail: 'too slow',
		});
	});
});

describe('safeLinks', () => {
	it('drops links that run code', () => {
		const svg = draw('digraph { a [URL="javascript:alert(1)"]; b [URL="https://example.com/"] }').output!;
		expect(safeLinks(svg)).not.toContain('javascript:');
		expect(safeLinks(svg)).toContain('https://example.com/');
	});
});
