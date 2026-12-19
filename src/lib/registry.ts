import type { AstroComponentFactory } from 'astro/runtime/server/index.js';
import { CATEGORIES, SECTIONS, type CategoryId, type SectionId, type Tool, type ToolMeta } from './tool';

const metaModules = import.meta.glob<{ default: ToolMeta }>('../tools/*/meta.ts', { eager: true });
const componentModules = import.meta.glob<{ default: AstroComponentFactory }>('../tools/*/Tool.astro');

const slugOf = (path: string) => path.split('/').at(-2)!;

/** Every tool, discovered from the filesystem and sorted by title. */
export const tools: Tool[] = Object.entries(metaModules)
	.filter(([path]) => !slugOf(path).startsWith('_'))
	.map(([path, mod]) => ({ slug: slugOf(path), ...mod.default }))
	.sort((a, b) => a.title.localeCompare(b.title));

for (const tool of tools) {
	if (!(tool.category in CATEGORIES)) {
		throw new Error(`Tool "${tool.slug}" has unknown category "${tool.category}".`);
	}
	for (const extra of tool.also ?? []) {
		if (!(extra in CATEGORIES) || extra === tool.category) {
			throw new Error(`Tool "${tool.slug}" has a bad "also" category "${extra}".`);
		}
	}
}

/** Each category with the tools whose home it is, then the tools that are `also` listed in it. */
export const toolsByCategory = (Object.keys(CATEGORIES) as CategoryId[])
	.map((id) => ({
		id,
		...CATEGORIES[id],
		/** Tools whose home is this category. */
		own: tools.filter((t) => t.category === id),
		/** Every tool listed here, including those `also` in it, sorted by title. */
		tools: tools.filter((t) => t.category === id || t.also?.includes(id)),
	}))
	.filter((c) => c.tools.length > 0);

/** The Everyday and Developer halves of the site, each with its categories. */
export const sections = (Object.keys(SECTIONS) as SectionId[]).map((id) => ({
	id,
	...SECTIONS[id],
	categories: toolsByCategory.filter((c) => c.section === id),
}));

export const sectionOf = (tool: Tool): SectionId => CATEGORIES[tool.category].section;

export function getTool(slug: string): Tool | undefined {
	return tools.find((t) => t.slug === slug);
}

export async function loadToolComponent(slug: string): Promise<AstroComponentFactory> {
	const loader = componentModules[`../tools/${slug}/Tool.astro`];
	if (!loader) throw new Error(`Tool "${slug}" is missing Tool.astro`);
	return (await loader()).default;
}
