import { describe, expect, it } from 'vitest';
import {
	looksLikeModule,
	addProblem,
	auditReport,
	auditSummary,
	cssRefs,
	isClutter,
	listPages,
	mimeOf,
	moduleRefs,
	resolveRef,
	rewriteCss,
	rewriteModule,
	rewriteSrcset,
	stripCommonRoot,
	tidySummary,
	toIssues,
	wcagCriteria,
	type Problem,
} from './logic';

const files = new Set([
	'index.html',
	'about.html',
	'blog/index.html',
	'blog/first post.html',
	'css/site.css',
	'img/logo.png',
	'js/app.js',
	'js/lib/util.js',
]);
const has = (path: string) => files.has(path);

describe('resolveRef', () => {
	it('resolves relative and root-relative references', () => {
		expect(resolveRef('index.html', 'css/site.css', has)).toEqual({
			kind: 'file',
			path: 'css/site.css',
			hash: '',
		});
		expect(resolveRef('blog/index.html', '../img/logo.png?v=3', has)).toEqual({
			kind: 'file',
			path: 'img/logo.png',
			hash: '',
		});
		expect(resolveRef('blog/index.html', '/css/site.css', has)).toMatchObject({ path: 'css/site.css' });
		expect(resolveRef('js/app.js', './lib/util.js', has)).toMatchObject({ path: 'js/lib/util.js' });
		expect(resolveRef('blog/index.html', 'first%20post.html#top', has)).toEqual({
			kind: 'file',
			path: 'blog/first post.html',
			hash: '#top',
		});
		expect(resolveRef('index.html', '../../escape.png', has)).toEqual({
			kind: 'missing',
			path: 'escape.png',
		});
	});

	it('resolves folders and extensionless links for pages only', () => {
		expect(resolveRef('index.html', 'blog/', has, true)).toMatchObject({ path: 'blog/index.html' });
		expect(resolveRef('index.html', 'blog', has, true)).toMatchObject({ path: 'blog/index.html' });
		expect(resolveRef('blog/index.html', '/', has, true)).toMatchObject({ path: 'index.html' });
		expect(resolveRef('index.html', 'about', has, true)).toMatchObject({ path: 'about.html' });
		expect(resolveRef('index.html', 'about', has)).toEqual({ kind: 'missing', path: 'about' });
		expect(resolveRef('index.html', 'https://tooli-site.invalid/about.html', has)).toMatchObject({
			path: 'about.html',
		});
		expect(resolveRef('index.html', 'https://tooli-site.invalid', has, true)).toMatchObject({
			path: 'index.html',
		});
	});

	it('leaves other sites, schemes and fragments alone', () => {
		expect(resolveRef('index.html', 'https://example.com/x.js', has)).toEqual({
			kind: 'external',
			url: 'https://example.com/x.js',
		});
		expect(resolveRef('index.html', '//cdn.example.com/x.js', has).kind).toBe('external');
		expect(resolveRef('index.html', 'mailto:a@example.com', has).kind).toBe('external');
		expect(resolveRef('index.html', 'data:image/png;base64,AA', has).kind).toBe('external');
		expect(resolveRef('index.html', '#contact', has)).toEqual({ kind: 'fragment', hash: '#contact' });
		expect(resolveRef('index.html', 'nope.png', has)).toEqual({ kind: 'missing', path: 'nope.png' });
	});
});

describe('CSS', () => {
	const css = `@import "base.css";
@import url('theme.css');
/* url(commented.png) */
body { background: url( "../img/bg.png" ) no-repeat, url(data:image/png;base64,AAAA); }
@font-face { src: url(fonts/a.woff2) format("woff2"), url('fonts/a.woff'); }
.icon { mask: url(#clip); }`;

	it('finds references', () => {
		expect(cssRefs(css)).toEqual([
			{ ref: 'base.css', imported: true },
			{ ref: 'theme.css', imported: true },
			{ ref: '../img/bg.png', imported: false },
			{ ref: 'fonts/a.woff2', imported: false },
			{ ref: 'fonts/a.woff', imported: false },
		]);
	});

	it('rewrites references and keeps the rest', () => {
		const out = rewriteCss(css, (ref) =>
			ref.endsWith('.png') || ref.endsWith('.css') ? `X:${ref}` : undefined,
		);
		expect(out).toContain('@import "X:base.css"');
		expect(out).toContain('@import url("X:theme.css")');
		expect(out).toContain('url("X:../img/bg.png") no-repeat, url(data:image/png;base64,AAAA)');
		expect(out).toContain('url(fonts/a.woff2)');
		expect(out).toContain('url(#clip)');
	});
});

describe('modules', () => {
	const source = `import a, { b as c } from './a.js';
import * as ns from "../lib/ns.js";
import './side-effect.js';
import React from 'react';
export { d } from './d.js';
export * from './e.js';
export * as f from './f.js';
const lazy = () => import('./lazy.js');
const other = import("/abs.js").then(m => m);
const computed = import(name);
const here = new URL('./pic.png', import.meta.url);
const text = "import x from './not-code.js'";`;

	it('finds local imports', () => {
		expect(moduleRefs(source)).toEqual([
			'./a.js',
			'../lib/ns.js',
			'./side-effect.js',
			'./d.js',
			'./e.js',
			'./f.js',
			'./not-code.js',
			'./lazy.js',
			'/abs.js',
		]);
	});

	it('rewrites local imports and import.meta.url, leaving packages alone', () => {
		const out = rewriteModule(source, 'js/app.js', (s) =>
			s === './side-effect.js' ? undefined : `r/${s.replace(/^[./]+/, '')}`,
		);
		expect(out).toContain(`from 'tooli-site:/r/a.js'`);
		expect(out).toContain(`from "tooli-site:/r/lib/ns.js"`);
		expect(out).toContain(`import './side-effect.js'`);
		expect(out).toContain(`from 'react'`);
		expect(out).toContain(`export { d } from 'tooli-site:/r/d.js'`);
		expect(out).toContain(`export * from 'tooli-site:/r/e.js'`);
		expect(out).toContain(`export * as f from 'tooli-site:/r/f.js'`);
		expect(out).toContain(`import('tooli-site:/r/lazy.js')`);
		expect(out).toContain(`import("tooli-site:/r/abs.js")`);
		expect(out).toContain('import(name)');
		expect(out).toContain(`new URL('./pic.png', "https://tooli-site.invalid/js/app.js")`);
	});

	it('handles minified code', () => {
		const min =
			'import{a as b}from"./x.js";import"./y.js";export{z}from"./z.js";const q=()=>import("./q.js");';
		expect(moduleRefs(min)).toEqual(['./x.js', './y.js', './z.js', './q.js']);
		expect(rewriteModule(min, 'm.js', (s) => s.slice(2))).toBe(
			'import{a as b}from"tooli-site:/x.js";import"tooli-site:/y.js";export{z}from"tooli-site:/z.js";const q=()=>import("tooli-site:/q.js");',
		);
	});
});

describe('site layout', () => {
	it('rewrites srcset', () => {
		expect(rewriteSrcset('a.png 1x, b.png 2x', (r) => `/${r}`)).toBe('/a.png 1x, /b.png 2x');
		expect(
			rewriteSrcset(' small.jpg 480w,\n large.jpg 1080w ', (r) => (r.startsWith('small') ? 'S' : undefined)),
		).toBe('S 480w, large.jpg 1080w');
		expect(rewriteSrcset('only.png', () => 'X')).toBe('X');
	});

	it('strips a shared top folder and spots clutter', () => {
		expect(stripCommonRoot(['dist/index.html', 'dist/css/a.css'])).toEqual({
			root: 'dist',
			paths: ['index.html', 'css/a.css'],
		});
		expect(stripCommonRoot(['index.html', 'css/a.css'])).toEqual({
			root: '',
			paths: ['index.html', 'css/a.css'],
		});
		expect(stripCommonRoot(['a/x', 'b/y']).root).toBe('');
		expect(isClutter('node_modules/x/index.js')).toBe(true);
		expect(isClutter('site/.git/config')).toBe(true);
		expect(isClutter('img/.DS_Store')).toBe(true);
		expect(isClutter('git/readme.html')).toBe(false);
	});

	it('lists pages with the home page first', () => {
		expect(listPages(files)).toEqual(['index.html', 'about.html', 'blog/index.html', 'blog/first post.html']);
		expect(mimeOf('a/b/Photo.JPG')).toBe('image/jpeg');
		expect(mimeOf('font.woff2')).toBe('font/woff2');
		expect(mimeOf('README')).toBe('application/octet-stream');
	});

	it('counts repeated problems', () => {
		const problems: Problem[] = [];
		addProblem(problems, 'missing', 'img/x.png');
		addProblem(problems, 'missing', 'img/x.png');
		addProblem(problems, 'internet', 'https://cdn.example.com/a.js');
		expect(problems).toEqual([
			{ kind: 'missing', text: 'img/x.png', count: 2 },
			{ kind: 'internet', text: 'https://cdn.example.com/a.js', count: 1 },
		]);
	});
});

describe('audit', () => {
	const raw = [
		{
			id: 'region',
			impact: 'moderate',
			help: 'All page content should be contained by landmarks',
			tags: ['best-practice'],
			nodes: [
				{
					target: ['div'],
					html: '<div>',
					failureSummary: 'Fix any of the following:\n  Some page content is not contained by landmarks',
				},
			],
		},
		{
			id: 'image-alt',
			impact: 'critical',
			help: 'Images must have alternative text',
			description: 'Ensure <img> elements have alternative text',
			helpUrl: 'https://example.com/image-alt',
			tags: ['wcag2a', 'wcag111', 'section508'],
			nodes: [
				{
					target: ['img.hero'],
					html: '<img class="hero" src="a.png">',
					failureSummary:
						'Fix any of the following:\n  Element does not have an alt attribute\n  aria-label attribute does not exist',
				},
				{ target: [['iframe', 'img']], html: '<img>', failureSummary: '' },
			],
		},
		{
			id: 'color-contrast',
			impact: 'serious',
			help: 'Elements must meet minimum color contrast',
			tags: ['wcag143'],
			nodes: [{ target: ['p'], html: '<p>' }],
		},
	];

	it('orders issues worst first and tidies the details', () => {
		const issues = toIssues(raw);
		expect(issues.map((i) => i.id)).toEqual(['image-alt', 'color-contrast', 'region']);
		expect(issues[0]!.wcag).toEqual(['1.1.1']);
		expect(issues[0]!.nodes[0]).toEqual({
			target: 'img.hero',
			html: '<img class="hero" src="a.png">',
			summary: 'Element does not have an alt attribute\naria-label attribute does not exist',
		});
		expect(issues[0]!.nodes[1]!.target).toBe('iframe img');
		expect(auditSummary(issues)).toBe('3 kinds of problem on 4 elements: 1 critical, 1 serious, 1 moderate.');
		expect(auditSummary([])).toMatch(/No problems/);
	});

	it('writes a Markdown report', () => {
		const report = auditReport('index.html', toIssues(raw));
		expect(report).toContain('# Accessibility check: index.html');
		expect(report).toContain('## Images must have alternative text (critical)');
		expect(report).toContain('WCAG 1.1.1 · rule `image-alt`');
		expect(report).toContain('- `img.hero`\n  - Element does not have an alt attribute');
	});

	it('reads WCAG criteria from tags', () => {
		expect(wcagCriteria(['wcag2aa', 'wcag143', 'wcag1410', 'cat.color'])).toEqual(['1.4.3', '1.4.10']);
		expect(tidySummary('Fix all of the following:\n  A\n\n  B')).toBe('A\nB');
	});
});

describe('looksLikeModule', () => {
	it('spots import and export statements', () => {
		expect(looksLikeModule("import { a } from './a.js';")).toBe(true);
		expect(looksLikeModule("'use strict';\nimport './side.js';")).toBe(true);
		expect(looksLikeModule('const x = 1;\nexport default x;')).toBe(true);
		expect(looksLikeModule('export { x };')).toBe(true);
	});
	it('leaves classic scripts alone', () => {
		expect(looksLikeModule('var important = 1; window.exports = {};')).toBe(false);
		expect(looksLikeModule("load().then(() => import('./later.js'));")).toBe(false);
	});
});
