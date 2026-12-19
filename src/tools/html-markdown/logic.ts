import { Marked } from 'marked';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

export interface MarkdownOptions {
	headingStyle: 'atx' | 'setext';
	bulletListMarker: '-' | '*' | '+';
	codeBlockStyle: 'fenced' | 'indented';
	/** Keep links as [text](url) inline, or collect them as references at the end. */
	linkStyle: 'inlined' | 'referenced';
}

export const DEFAULT_OPTIONS: MarkdownOptions = {
	headingStyle: 'atx',
	bulletListMarker: '-',
	codeBlockStyle: 'fenced',
	linkStyle: 'inlined',
};

/** HTML → Markdown (GitHub-flavoured: tables, strikethrough, task lists). */
export function htmlToMarkdown(html: string, options: MarkdownOptions = DEFAULT_OPTIONS): string {
	if (!html.trim()) return '';
	const service = new TurndownService({ ...options, emDelimiter: '_', strongDelimiter: '**', fence: '```' });
	service.use(gfm);
	// Drop things that never belong in Markdown.
	service.remove([
		'script',
		'style',
		'noscript',
		'template',
		'iframe',
		'object',
		'embed',
		'head',
		'meta',
		'link',
	]);
	// Word and Google Docs wrap everything in spans with styles; keep only their text.
	service.addRule('comments', { filter: (node) => node.nodeType === 8, replacement: () => '' });
	return service
		.turndown(html)
		.replace(/\u00a0/g, ' ')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

const marked = new Marked({ gfm: true, breaks: false, async: false });

/** Markdown → HTML, unsanitised: only show it in a page after DOMPurify. */
export function markdownToHtml(md: string): string {
	if (!md.trim()) return '';
	return (marked.parse(md, { async: false }) as string).trim();
}
