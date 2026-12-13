import type { AstroComponentFactory } from 'astro/runtime/server/index.js';
import { CATEGORIES, type CategoryId, type Tool, type ToolMeta } from './tool';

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
}

export const toolsByCategory = (Object.keys(CATEGORIES) as CategoryId[])
	.map((id) => ({ id, ...CATEGORIES[id], tools: tools.filter((t) => t.category === id) }))
	.filter((c) => c.tools.length > 0);

export function getTool(slug: string): Tool | undefined {
	return tools.find((t) => t.slug === slug);
}

export async function loadToolComponent(slug: string): Promise<AstroComponentFactory> {
	const loader = componentModules[`../tools/${slug}/Tool.astro`];
	if (!loader) throw new Error(`Tool "${slug}" is missing Tool.astro`);
	return (await loader()).default;
}
