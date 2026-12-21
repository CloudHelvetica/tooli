/**
 * Pure helpers for the site preview: resolving the references a page makes to other files,
 * rewriting CSS and JavaScript modules so they can load from memory, and summarising an
 * accessibility audit. No DOM access here.
 */

/** Inside the preview, files live at this pretend address. Nothing is ever sent to it. */
export const VIRTUAL_ORIGIN = 'https://tooli-site.invalid';
/** Import specifiers of local modules are rewritten to this scheme and mapped with an import map. */
export const MODULE_SCHEME = 'tooli-site:/';

const MIME: Record<string, string> = {
	html: 'text/html',
	htm: 'text/html',
	css: 'text/css',
	js: 'text/javascript',
	mjs: 'text/javascript',
	json: 'application/json',
	map: 'application/json',
	webmanifest: 'application/manifest+json',
	xml: 'application/xml',
	txt: 'text/plain',
	md: 'text/markdown',
	csv: 'text/csv',
	svg: 'image/svg+xml',
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	ico: 'image/x-icon',
	bmp: 'image/bmp',
	woff: 'font/woff',
	woff2: 'font/woff2',
	ttf: 'font/ttf',
	otf: 'font/otf',
	eot: 'application/vnd.ms-fontobject',
	mp4: 'video/mp4',
	webm: 'video/webm',
	ogv: 'video/ogg',
	mp3: 'audio/mpeg',
	ogg: 'audio/ogg',
	wav: 'audio/wav',
	m4a: 'audio/mp4',
	pdf: 'application/pdf',
	wasm: 'application/wasm',
	vtt: 'text/vtt',
};

export function extension(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function mimeOf(path: string): string {
	return MIME[extension(path)] ?? 'application/octet-stream';
}

export const isHtml = (path: string) => /\.html?$/i.test(path);

/** What a reference points at. */
export type Target =
	| { kind: 'file'; path: string; hash: string }
	/** A path inside the site that no file matches. */
	| { kind: 'missing'; path: string }
	/** Another site, or a scheme such as mailto: or data: that isn't a file. */
	| { kind: 'external'; url: string }
	/** "#section": a place on the same page. */
	| { kind: 'fragment'; hash: string };

function normalise(segments: string[]): string {
	const out: string[] = [];
	for (const segment of segments) {
		if (segment === '..') out.pop();
		else if (segment && segment !== '.') out.push(segment);
	}
	return out.join('/');
}

/**
 * Resolve a reference found in `from` (a file path such as "blog/post.html") against the set of
 * files in the site. Root-relative references ("/css/site.css") start from the site's top folder.
 * With `page`, a folder resolves to its index.html and "about" to "about.html", as web servers do.
 */
export function resolveRef(from: string, ref: string, has: (path: string) => boolean, page = false): Target {
	let text = ref.trim();
	if (!text) return { kind: 'fragment', hash: '' };
	if (text.startsWith(VIRTUAL_ORIGIN)) text = text.slice(VIRTUAL_ORIGIN.length) || '/';
	if (text.startsWith('#')) return { kind: 'fragment', hash: text };
	if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) return { kind: 'external', url: text };
	const hashAt = text.indexOf('#');
	const hash = hashAt < 0 ? '' : text.slice(hashAt);
	let path = (hashAt < 0 ? text : text.slice(0, hashAt)).split('?')[0]!;
	try {
		path = decodeURIComponent(path);
	} catch {
		/* keep it as written */
	}
	const folder = path.endsWith('/') || path === '';
	const base = path.startsWith('/') ? [] : from.split('/').slice(0, -1);
	const resolved = normalise([...base, ...path.split('/')]);
	const candidates = folder ? [] : [resolved];
	if (page || folder) {
		candidates.push(resolved ? `${resolved}/index.html` : 'index.html');
		if (!folder && !/\.[a-z0-9]+$/i.test(resolved)) candidates.push(`${resolved}.html`);
	}
	const found = candidates.find((candidate) => has(candidate));
	return found !== undefined
		? { kind: 'file', path: found, hash }
		: { kind: 'missing', path: resolved || 'index.html' };
}

// ---- CSS --------------------------------------------------------------------------------------

const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]+)"|'([^']+)')/gi;

/** Every file reference in a stylesheet: url(…) values and @import "…" targets. */
export function cssRefs(css: string): { ref: string; imported: boolean }[] {
	const refs: { ref: string; imported: boolean }[] = [];
	const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const imports = new Set<string>();
	for (const match of text.matchAll(CSS_IMPORT)) {
		imports.add(match[1] ?? match[2]!);
		refs.push({ ref: match[1] ?? match[2]!, imported: true });
	}
	for (const match of text.matchAll(/@import\s+url\(\s*["']?([^)"']+)["']?\s*\)/gi)) imports.add(match[1]!);
	for (const match of text.matchAll(CSS_URL)) {
		const ref = match[1] ?? match[2] ?? match[3]!;
		refs.push({ ref, imported: imports.has(ref) });
	}
	return refs.filter((r) => r.ref && !r.ref.startsWith('data:') && !r.ref.startsWith('#'));
}

/** Replace references in a stylesheet. `replace` returns the new address, or undefined to keep one. */
export function rewriteCss(css: string, replace: (ref: string) => string | undefined): string {
	return css
		.replace(CSS_IMPORT, (whole, a?: string, b?: string) => {
			const next = replace(a ?? b!);
			return next === undefined ? whole : `@import "${next}"`;
		})
		.replace(CSS_URL, (whole, a?: string, b?: string, c?: string) => {
			const ref = a ?? b ?? c!;
			if (!ref || ref.startsWith('data:') || ref.startsWith('#')) return whole;
			const next = replace(ref);
			return next === undefined ? whole : `url("${next}")`;
		});
}

// ---- JavaScript modules -----------------------------------------------------------------------

const STATIC_IMPORT =
	/(\bimport\s*(?:[\w$*{}\s,]+?\s*from\s*)?|\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*)(["'])([^"'\n]+)\2/g;
const DYNAMIC_IMPORT = /(\bimport\s*\(\s*)(["'])([^"'\n]+)\2(\s*[,)])/g;

const isRelative = (specifier: string) => /^(\.\.?\/|\/)/.test(specifier);

/** Whether a script uses import or export statements, so it only works as a module. */
export function looksLikeModule(source: string): boolean {
	return /^\s*(import\s*(["'{*]|[\w$]+\s*(,|from\b))|export\s+(default\b|const\b|let\b|var\b|function\b|class\b|async\b|\{|\*))/m.test(
		source,
	);
}

/** The local files a module imports, statically or with import("…"). */
export function moduleRefs(source: string): string[] {
	const refs = new Set<string>();
	for (const match of source.matchAll(STATIC_IMPORT)) if (isRelative(match[3]!)) refs.add(match[3]!);
	for (const match of source.matchAll(DYNAMIC_IMPORT)) if (isRelative(match[3]!)) refs.add(match[3]!);
	return [...refs];
}

/**
 * Rewrite a module so its relative imports name files by their place in the site
 * ("tooli-site:/js/util.js"), which an import map then points at the code. `import.meta.url`
 * becomes the file's pretend address, so `new URL('x.png', import.meta.url)` still resolves.
 */
export function rewriteModule(
	source: string,
	path: string,
	resolve: (specifier: string) => string | undefined,
): string {
	const swap = (specifier: string) => {
		if (!isRelative(specifier)) return undefined;
		const target = resolve(specifier);
		return target === undefined ? undefined : `${MODULE_SCHEME}${target}`;
	};
	return source
		.replace(STATIC_IMPORT, (whole, lead: string, quote: string, specifier: string) => {
			const next = swap(specifier);
			return next === undefined ? whole : `${lead}${quote}${next}${quote}`;
		})
		.replace(DYNAMIC_IMPORT, (whole, lead: string, quote: string, specifier: string, tail: string) => {
			const next = swap(specifier);
			return next === undefined ? whole : `${lead}${quote}${next}${quote}${tail}`;
		})
		.replace(/\bimport\.meta\.url\b/g, JSON.stringify(`${VIRTUAL_ORIGIN}/${path}`));
}

// ---- srcset -----------------------------------------------------------------------------------

/** Replace each address in a srcset ("a.png 1x, b.png 2x"), keeping the descriptors. */
export function rewriteSrcset(srcset: string, replace: (ref: string) => string | undefined): string {
	return srcset
		.split(/,(?=\s*\S)/)
		.map((part) => {
			const trimmed = part.trim();
			if (!trimmed) return '';
			const space = trimmed.search(/\s/);
			const ref = space < 0 ? trimmed : trimmed.slice(0, space);
			const rest = space < 0 ? '' : trimmed.slice(space);
			return `${replace(ref) ?? ref}${rest}`;
		})
		.filter(Boolean)
		.join(', ');
}

// ---- Site layout ------------------------------------------------------------------------------

/** If every path sits in one top folder (as in a picked folder or most zips), drop that folder. */
export function stripCommonRoot(paths: string[]): { root: string; paths: string[] } {
	const first = paths[0]?.split('/')[0];
	if (!first || paths.some((path) => !path.startsWith(`${first}/`))) return { root: '', paths };
	return { root: first, paths: paths.map((path) => path.slice(first.length + 1)) };
}

/** Files that are never part of a site: version control, dependencies, OS clutter. */
export function isClutter(path: string): boolean {
	return (
		/(^|\/)(\.git|\.svn|\.hg|node_modules|__MACOSX)\//.test(path) ||
		/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(path)
	);
}

/** The pages of a site, home page first, then by depth and name. */
export function listPages(paths: Iterable<string>): string[] {
	const depth = (path: string) => path.split('/').length;
	const rank = (path: string) => (path === 'index.html' ? 0 : path.endsWith('/index.html') ? 1 : 2);
	return [...paths]
		.filter(isHtml)
		.sort((a, b) => depth(a) - depth(b) || rank(a) - rank(b) || a.localeCompare(b));
}

// ---- Problems ---------------------------------------------------------------------------------

export interface Problem {
	kind: 'missing' | 'internet' | 'error';
	text: string;
	count: number;
}

/** Add a problem to the list, counting repeats instead of listing them again. */
export function addProblem(problems: Problem[], kind: Problem['kind'], text: string): Problem[] {
	const existing = problems.find((p) => p.kind === kind && p.text === text);
	if (existing) existing.count++;
	else problems.push({ kind, text, count: 1 });
	return problems;
}

// ---- Accessibility audit ----------------------------------------------------------------------

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';

export interface AuditNode {
	/** A CSS selector for the element. */
	target: string;
	html: string;
	/** What to fix, in axe's words. */
	summary: string;
}

export interface AuditIssue {
	id: string;
	impact: Impact;
	help: string;
	description: string;
	helpUrl: string;
	/** WCAG success criteria it relates to, e.g. ["1.4.3"]. */
	wcag: string[];
	nodes: AuditNode[];
}

export const IMPACTS: Impact[] = ['critical', 'serious', 'moderate', 'minor'];

export const IMPACT_TEXT: Record<Impact, string> = {
	critical: 'Blocks some people completely',
	serious: 'A serious barrier',
	moderate: 'Causes some difficulty',
	minor: 'A nuisance',
};

/** "wcag143" → "1.4.3", "wcag1410" → "1.4.10"; other tags are dropped. */
export function wcagCriteria(tags: readonly string[]): string[] {
	return tags
		.map((tag) => /^wcag(\d)(\d)(\d{1,2})$/.exec(tag))
		.filter((m): m is RegExpExecArray => !!m)
		.map((m) => `${m[1]}.${m[2]}.${m[3]}`);
}

/** Tidy axe's "Fix any of the following:\n  …" into one readable sentence per line. */
export function tidySummary(summary: string): string {
	return summary
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => line.replace(/^Fix (any|all|one) of the following:$/, '').trim())
		.filter(Boolean)
		.join('\n');
}

/** Turn axe's raw violations (or "incomplete" checks) into issues, worst first. */
export function toIssues(raw: readonly any[]): AuditIssue[] {
	return raw
		.map((rule): AuditIssue => ({
			id: String(rule.id),
			impact: IMPACTS.includes(rule.impact) ? rule.impact : 'minor',
			help: String(rule.help ?? rule.id),
			description: String(rule.description ?? ''),
			helpUrl: String(rule.helpUrl ?? ''),
			wcag: wcagCriteria(Array.isArray(rule.tags) ? rule.tags : []),
			nodes: (Array.isArray(rule.nodes) ? rule.nodes : []).map((node: any) => ({
				target: (Array.isArray(node.target) ? node.target : []).flat().join(' '),
				html: String(node.html ?? '').slice(0, 400),
				summary: tidySummary(String(node.failureSummary ?? '')),
			})),
		}))
		.sort((a, b) => IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact) || b.nodes.length - a.nodes.length);
}

export function auditSummary(issues: readonly AuditIssue[]): string {
	if (!issues.length) return 'No problems found by the automatic checks.';
	const elements = issues.reduce((sum, issue) => sum + issue.nodes.length, 0);
	const counts = IMPACTS.map((impact) => [impact, issues.filter((i) => i.impact === impact).length] as const)
		.filter(([, n]) => n)
		.map(([impact, n]) => `${n} ${impact}`)
		.join(', ');
	return `${issues.length} ${issues.length === 1 ? 'kind of problem' : 'kinds of problem'} on ${elements} ${elements === 1 ? 'element' : 'elements'}: ${counts}.`;
}

/** The audit as Markdown, for pasting into an issue tracker. */
export function auditReport(page: string, issues: readonly AuditIssue[]): string {
	const lines = [`# Accessibility check: ${page}`, '', auditSummary(issues), ''];
	for (const issue of issues) {
		lines.push(`## ${issue.help} (${issue.impact})`, '');
		if (issue.wcag.length) lines.push(`WCAG ${issue.wcag.join(', ')} · rule \`${issue.id}\``, '');
		for (const node of issue.nodes) {
			lines.push(`- \`${node.target}\``);
			for (const line of node.summary.split('\n').filter(Boolean)) lines.push(`  - ${line}`);
		}
		lines.push('');
	}
	return lines.join('\n').trimEnd() + '\n';
}
