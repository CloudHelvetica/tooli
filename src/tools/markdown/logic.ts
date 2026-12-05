import { Marked } from 'marked';

const marked = new Marked({ gfm: true, breaks: false, async: false });

/**
 * Render Markdown (GitHub-flavoured) to an HTML string.
 *
 * The result is NOT sanitised — raw HTML in the source passes straight through.
 * Always run it through DOMPurify before inserting it into a page.
 */
export function renderMarkdown(src: string): string {
	return marked.parse(src, { async: false });
}

export const SAMPLE = `# Markdown Preview

Type on the left, see the result on the right. **Bold**, *italic*, ~~strikethrough~~ and \`inline code\` all work.

## Lists

- Runs entirely in your browser
- GitHub-flavoured Markdown
  - Nested items
- [Links](https://example.com) open in a new tab

1. First
2. Second

- [x] Write Markdown
- [ ] Ship it

## Code

\`\`\`js
function greet(name) {
	return \`Hello, \${name}!\`;
}
\`\`\`

## Table

| Syntax    | Result     | Notes        |
| --------- | ---------- | ------------ |
| \`**a**\`   | **a**      | Bold         |
| \`*a*\`     | *a*        | Italic       |
| \`~~a~~\`   | ~~a~~      | GFM only     |

> Blockquotes are good for callouts
> that span several lines.

---

That's it — clear this and paste your own document.
`;
