#!/usr/bin/env node
/**
 * Scaffold a new tool:  npm run new-tool -- <slug> ["Title"] [category]
 * Creates src/tools/<slug>/{meta.ts,logic.ts,logic.test.ts,Tool.astro}.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CATEGORIES = [
	'pdf',
	'images',
	'media',
	'documents',
	'productivity',
	'data',
	'encoding',
	'web',
	'security',
	'generators',
];
const [slug, titleArg, category = 'documents'] = process.argv.slice(2);

if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
	console.error('Usage: npm run new-tool -- <kebab-case-slug> ["Title"] [category]');
	console.error(`Categories: ${CATEGORIES.join(', ')}`);
	process.exit(1);
}
if (!CATEGORIES.includes(category)) {
	console.error(`Unknown category "${category}". Use one of: ${CATEGORIES.join(', ')}`);
	process.exit(1);
}

const title = titleArg ?? slug.replace(/(^|-)(\w)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
const dir = join(fileURLToPath(new URL('..', import.meta.url)), 'src', 'tools', slug);
if (existsSync(dir)) {
	console.error(`src/tools/${slug} already exists.`);
	process.exit(1);
}

const files = {
	'meta.ts': `import { defineTool } from '~/lib/tool';

export default defineTool({
	title: ${JSON.stringify(title)},
	description: 'TODO: one sentence describing what this tool does.',
	icon: 'wrench', // any name from https://lucide.dev/icons
	category: '${category}',
	keywords: [],
});
`,
	'logic.ts': `/** Pure logic for ${title}. No DOM access here, so it stays easy to test. */
export function transform(input: string): string {
	return input.toUpperCase();
}
`,
	'logic.test.ts': `import { describe, expect, it } from 'vitest';
import { transform } from './logic';

describe('${slug}', () => {
	it('transforms input', () => {
		expect(transform('hello')).toBe('HELLO');
	});
});
`,
	'Tool.astro': `---
import Notice from '~/components/ui/Notice.astro';
import TextArea from '~/components/ui/TextArea.astro';
---

<div class="tool-stack">
	<div class="tool-split">
		<TextArea id="input" label="Input" placeholder="Type or paste here…" paste clear />
		<TextArea id="output" label="Output" readonly copy />
	</div>
	<Notice />
</div>

<script>
	import { attempt, live, setVal, val } from '~/lib/dom';
	import { transform } from './logic';

	live(['input'], () => {
		setVal('output', attempt(() => transform(val('input'))) ?? '');
	});
</script>
`,
};

mkdirSync(dir, { recursive: true });
for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);

console.log(`Created src/tools/${slug}/`);
console.log(`  npm run dev   → http://localhost:4321/${slug}`);
console.log(`  npm test      → runs src/tools/${slug}/logic.test.ts`);
