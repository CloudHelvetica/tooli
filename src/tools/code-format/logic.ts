/**
 * Beautify and minify HTML, CSS and JavaScript. The libraries load on first use.
 * `detectLanguage` and `minifyHtml` are pure and synchronous.
 */

export type Language = 'html' | 'css' | 'js';
export type Mode = 'beautify' | 'minify';

export interface FormatOptions {
	/** Spaces per indent level, or 0 for tabs. */
	indent: number;
}

/** Guess the language of a snippet from its first meaningful characters. */
export function detectLanguage(code: string): Language {
	const text = code.replace(/^\uFEFF/, '').trimStart();
	if (
		/^<(!doctype|html|head|body|div|p|span|a|ul|ol|table|section|main|header|footer|nav|svg|template|!--|[a-z][\w-]*[\s>/])/i.test(
			text,
		)
	) {
		return 'html';
	}
	// CSS: selectors followed by a block of property: value pairs, or at-rules like @media.
	if (/^@(media|import|charset|font-face|keyframes|supports|layer|tailwind|container)\b/i.test(text))
		return 'css';
	if (
		/^[^{}();=]*\{\s*(--)?[a-z-]+\s*:[^;{}]*;?/i.test(text) &&
		!/^(function|const|let|var|if|for|while|class|import|export|return)\b/.test(text)
	) {
		return 'css';
	}
	return 'js';
}

const PRESERVE = ['pre', 'textarea', 'script', 'style'];

/** Elements that start a new block, so whitespace beside their tags never shows on the page. */
const BLOCK = new Set(
	'html head body title meta link base script style noscript template div p ul ol li dl dt dd table thead tbody tfoot tr td th caption colgroup col section article aside header footer nav main figure figcaption form fieldset legend h1 h2 h3 h4 h5 h6 hr br blockquote pre address details summary dialog option optgroup select'.split(
		' ',
	),
);

/**
 * A conservative HTML minifier: drops comments (not conditional ones), collapses whitespace to
 * single spaces and removes it next to block elements, leaving the content of <pre>, <textarea>,
 * <script> and <style> as it is, unless `inline` is given to minify script and style contents.
 */
export function minifyHtml(
	html: string,
	inline: { css?: (code: string) => string; js?: (code: string) => string } = {},
): string {
	const kept: string[] = [];
	const pattern = new RegExp(
		`<!--(?!\\[if)[\\s\\S]*?-->|<(${PRESERVE.join('|')})\\b([^>]*)>([\\s\\S]*?)</\\1\\s*>`,
		'gi',
	);
	// Set preserved blocks aside behind placeholders that look like empty <pre> tags to `collapse`.
	const shell = html.replace(pattern, (whole, tag: string | undefined, rawAttrs: string, content: string) => {
		if (!tag) return '';
		const attrs = collapseAttributes(rawAttrs);
		let body = content;
		const name = tag.toLowerCase();
		const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
		const isJs = !type || /javascript|ecmascript|module/.test(type);
		if (name === 'style' && inline.css && body.trim()) body = inline.css(body);
		if (name === 'script' && isJs && inline.js && body.trim() && !/\bsrc\s*=/i.test(attrs))
			body = inline.js(body);
		kept.push(`<${tag}${attrs}>${body}</${tag}>`);
		return `<${name} data-tooli-keep="${kept.length - 1}"></${name}>`;
	});
	return collapse(shell)
		.replace(/<([a-z]+) data-tooli-keep="(\d+)"><\/\1>/g, (_, __, index: string) => kept[Number(index)])
		.trim();
}

function collapseAttributes(attrs: string): string {
	return attrs
		.replace(/\s+/g, ' ')
		.replace(/\s+$/, '')
		.replace(/\s*=\s*/g, '=');
}

function collapse(text: string): string {
	return text
		.replace(
			/<([a-z][^\s>/]*)((?:\s+[^>]*?)?)\s*(\/?)>/gi,
			(_, name, attrs, slash) => `<${name}${collapseAttributes(attrs)}${slash}>`,
		)
		.replace(/\s+/g, ' ')
		.replace(
			/(<\/?([a-z][\w-]*)[^>]*>|<!--[\s\S]*?-->) (?=<(\/?)([a-z][\w-]*)|<!)/gi,
			(match, tag, before, _slash, after) => {
				const block = (name?: string) => !name || BLOCK.has(name.toLowerCase());
				return block(before) || block(after) ? tag : match;
			},
		)
		.replace(/^ (?=<)/, '');
}

export interface FormatResult {
	output: string;
	inputBytes: number;
	outputBytes: number;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Beautify or minify `code`. Throws a readable error when the code can't be parsed. */
export async function formatCode(
	code: string,
	language: Language,
	mode: Mode,
	options: FormatOptions,
): Promise<FormatResult> {
	const output = mode === 'beautify' ? await beautify(code, language, options) : await minify(code, language);
	return { output, inputBytes: bytes(code), outputBytes: bytes(output) };
}

async function beautify(code: string, language: Language, { indent }: FormatOptions): Promise<string> {
	const { default: beautifier } = await import('js-beautify');
	const common = {
		indent_size: indent || 1,
		indent_char: indent ? ' ' : '\t',
		indent_with_tabs: indent === 0,
		end_with_newline: false,
		preserve_newlines: true,
		max_preserve_newlines: 2,
	};
	if (language === 'css') return beautifier.css(code, common);
	if (language === 'html') {
		return beautifier.html(code, {
			...common,
			indent_inner_html: true,
			wrap_line_length: 0,
			extra_liners: [],
		});
	}
	return beautifier.js(code, { ...common, space_after_anon_function: true });
}

async function minify(code: string, language: Language): Promise<string> {
	if (language === 'css') return minifyCss(code, await import('csso'));
	if (language === 'js') return minifyJs(code);
	const csso = await import('csso');
	// Inline scripts are minified with Terser up front, as minifyHtml's callback is synchronous.
	const scripts = new Map<string, string>();
	for (const match of code.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
		const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(match[1])?.[1]?.toLowerCase();
		if ((!type || /javascript|ecmascript|module/.test(type)) && match[2].trim()) {
			try {
				scripts.set(match[2], await minifyJs(match[2], type === 'module'));
			} catch {
				/* leave a script that doesn't parse as it is */
			}
		}
	}
	return minifyHtml(code, {
		css: (body) => {
			try {
				return minifyCss(body, csso);
			} catch {
				return body;
			}
		},
		js: (body) => scripts.get(body) ?? body,
	});
}

function minifyCss(code: string, csso: typeof import('csso')): string {
	const css = csso.minify(code, { restructure: false }).css;
	if (!css.trim() && code.replace(/\/\*[\s\S]*?\*\//g, '').trim())
		throw new Error('This CSS couldn’t be parsed.');
	return css;
}

async function minifyJs(code: string, module = false): Promise<string> {
	const { minify } = await import('terser');
	try {
		const result = await minify(code, { module, compress: true, mangle: true, format: { comments: false } });
		return result.code ?? '';
	} catch (error) {
		const e = error as { message?: string; line?: number; col?: number };
		const where = e.line ? ` (line ${e.line}, column ${(e.col ?? 0) + 1})` : '';
		throw new Error(`This JavaScript couldn’t be parsed: ${e.message ?? String(error)}${where}.`);
	}
}
