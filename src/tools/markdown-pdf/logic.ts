/** Build a print-ready HTML document from rendered (and already sanitised) Markdown. Pure. */

export type Theme = 'clean' | 'serif' | 'github';
export type PageSize = 'A4' | 'Letter' | 'Legal' | 'A5';

export interface DocumentOptions {
	theme: Theme;
	pageSize: PageSize;
	/** Base font size in points. */
	fontSize: number;
	/** Page margin in millimetres. */
	margin: number;
	pageNumbers: boolean;
	title: string;
}

const FONTS: Record<Theme, { body: string; headings: string }> = {
	clean: {
		body: "'Inter Variable', 'Segoe UI', system-ui, -apple-system, sans-serif",
		headings: "'Inter Variable', 'Segoe UI', system-ui, -apple-system, sans-serif",
	},
	serif: {
		body: "Charter, 'Bitstream Charter', 'Iowan Old Style', Georgia, 'Times New Roman', serif",
		headings: "'Inter Variable', 'Segoe UI', system-ui, sans-serif",
	},
	github: {
		body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif",
		headings: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif",
	},
};

/** The first top-level heading's text, for the document title and file name. */
export function titleFromMarkdown(markdown: string): string {
	const atx = /^#[ \t]+(.+?)[ \t#]*$/m.exec(markdown)?.[1];
	const setext = /^(?!\s*$)(.+)\n=+\s*$/m.exec(markdown)?.[1];
	const raw = atx ?? setext ?? '';
	return raw
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_`~]/g, '')
		.trim();
}

/** A safe file name from a title: "My Report: Q4" → "My Report - Q4.pdf". */
export function pdfFileName(title: string): string {
	const base = title
		.replace(/[\\/:*?"<>|]+/g, ' - ')
		.replace(/\s+/g, ' ')
		.replace(/^[\s.-]+|[\s.-]+$/g, '')
		.slice(0, 80);
	return `${base || 'document'}.pdf`;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function documentCss(options: DocumentOptions): string {
	const fonts = FONTS[options.theme];
	const accent = options.theme === 'github' ? '#0969da' : '#4f46e5';
	const rule = options.theme === 'github' ? '#d1d9e0' : '#e4e4e7';
	return `
@page {
	size: ${options.pageSize};
	margin: ${options.margin}mm;
	${options.pageNumbers ? `@bottom-center { content: counter(page) " / " counter(pages); font: 9pt ${fonts.body}; color: #71717a; }` : ''}
}
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
	margin: 0;
	font-family: ${fonts.body};
	font-size: ${options.fontSize}pt;
	line-height: ${options.theme === 'serif' ? 1.6 : 1.55};
	color: #18181b;
	overflow-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
	font-family: ${fonts.headings};
	line-height: 1.25;
	margin: 1.4em 0 0.5em;
	break-after: avoid;
	page-break-after: avoid;
}
h1 { font-size: 2em; margin-top: 0; ${options.theme === 'github' ? `padding-bottom: .3em; border-bottom: 1px solid ${rule};` : ''} }
h2 { font-size: 1.5em; ${options.theme === 'github' ? `padding-bottom: .3em; border-bottom: 1px solid ${rule};` : ''} }
h3 { font-size: 1.25em; }
h4 { font-size: 1em; }
p, ul, ol, dl, table, pre, blockquote, figure { margin: 0 0 0.9em; }
li + li { margin-top: 0.25em; }
a { color: ${accent}; text-decoration: none; }
img { max-width: 100%; height: auto; }
hr { border: 0; border-top: 1px solid ${rule}; margin: 1.6em 0; }
blockquote { margin-left: 0; padding: 0.1em 1em; color: #52525b; border-left: 4px solid ${rule}; }
code, pre { font-family: 'JetBrains Mono Variable', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; font-size: 0.88em; }
code { background: #f4f4f5; padding: 0.1em 0.35em; border-radius: 4px; }
pre { background: #f4f4f5; padding: 0.9em 1em; border-radius: 6px; white-space: pre-wrap; break-inside: avoid; }
pre code { background: none; padding: 0; font-size: 1em; }
table { border-collapse: collapse; width: 100%; break-inside: auto; }
tr { break-inside: avoid; }
th, td { border: 1px solid ${rule}; padding: 0.4em 0.7em; text-align: left; vertical-align: top; }
th { background: #f4f4f5; font-weight: 600; }
input[type=checkbox] { margin: 0 0.4em 0 0; vertical-align: middle; }
li:has(> input[type=checkbox]) { list-style: none; margin-left: -1.3em; }
.page-break { break-after: page; page-break-after: always; }
@media screen {
	body { padding: ${options.margin}mm; }
}
`.trim();
}

/** A complete HTML document for the preview frame and for printing to PDF. */
export function buildDocument(bodyHtml: string, options: DocumentOptions): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(options.title || 'Document')}</title>
<style>${documentCss(options)}</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

/** Turn `<!-- pagebreak -->` and `\pagebreak` lines into page breaks before rendering. */
export function withPageBreaks(markdown: string): string {
	return markdown.replace(
		/^[ \t]*(?:<!--\s*page-?break\s*-->|\\(?:pagebreak|newpage))[ \t]*$/gim,
		'<div class="page-break"></div>',
	);
}

export const SAMPLE = `# Project proposal

**Prepared for:** Acme Ltd · **Date:** 19 December 2026

## Summary

This proposal sets out a plan to move our document tools into the browser, so that files
never leave the user's device. It is written in *Markdown* and saved as a PDF with Tooli.

## Goals

1. Keep every file on the user's device
2. Work offline once loaded
3. Ship the first tools by **March**

- [x] Research
- [ ] Prototype
- [ ] Launch

## Budget

| Item        | Cost    | Notes            |
| ----------- | ------: | ---------------- |
| Design      | £4,000  | Two weeks        |
| Development | £12,000 | Six weeks        |
| Testing     | £2,500  | Including mobile |

> "The best file upload is the one you never have to do."

## Example code

\`\`\`js
const pdf = await createPdf(markdown);
download('proposal.pdf', pdf);
\`\`\`

<!-- pagebreak -->

## Appendix

Put \`<!-- pagebreak -->\` on its own line to start a new page.
`;
