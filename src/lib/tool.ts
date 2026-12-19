/**
 * The tool contract.
 *
 * A tool is a folder in `src/tools/<slug>/` containing:
 *   - `meta.ts`       → `export default defineTool({...})`
 *   - `Tool.astro`    → the UI (rendered inside the shared ToolLayout)
 *   - `logic.ts`      → pure, framework-free functions (optional but encouraged)
 *   - `logic.test.ts` → vitest unit tests for the logic
 *
 * The folder name is the URL slug. Nothing else needs registering.
 */

/**
 * The two halves of the site: tools for anyone, and tools for developers. Each has its own home
 * page (`path`), and the sidebar groups categories under them.
 */
export const SECTIONS = {
	everyday: { label: 'Everyday', icon: 'house', path: '' },
	dev: { label: 'Developer', icon: 'code-xml', path: 'dev' },
} as const;

export type SectionId = keyof typeof SECTIONS;

/** In the order they appear on the home pages and in the sidebar: the most used first. */
export const CATEGORIES = {
	pdf: { label: 'PDF', icon: 'file-text', section: 'everyday' },
	images: { label: 'Images & Design', icon: 'file-image', section: 'everyday' },
	media: { label: 'Audio & Video', icon: 'clapperboard', section: 'everyday' },
	documents: { label: 'Documents & Text', icon: 'type', section: 'everyday' },
	productivity: { label: 'Productivity', icon: 'briefcase', section: 'everyday' },
	data: { label: 'Data & Formats', icon: 'braces', section: 'dev' },
	encoding: { label: 'Encode & Decode', icon: 'binary', section: 'dev' },
	web: { label: 'Web & Network', icon: 'globe', section: 'dev' },
	security: { label: 'Security', icon: 'shield-check', section: 'dev' },
	generators: { label: 'Generators & Time', icon: 'sparkles', section: 'dev' },
} as const satisfies Record<string, { label: string; icon: string; section: SectionId }>;

export type CategoryId = keyof typeof CATEGORIES;

export interface ToolMeta {
	/** Display name, e.g. "Base64". */
	title: string;
	/** One sentence shown on cards, the tool page and in <meta description>. */
	description: string;
	/** A Lucide icon name (https://lucide.dev/icons), e.g. "braces". */
	icon: string;
	category: CategoryId;
	/** Other categories the tool is also listed in on the home pages, e.g. a colour tool under Web. */
	also?: CategoryId[];
	/** Experimental: shown with a "Labs" badge. */
	labs?: boolean;
	/** Extra search terms for the command palette. */
	keywords?: string[];
	/**
	 * Set when the tool talks to the network (e.g. DNS lookups). Shown to the
	 * user instead of the default "runs locally" badge. Describe who receives what.
	 */
	network?: string;
	/**
	 * File types the tool opens, as in an `<input accept>`: MIME types, `image/*` wildcards or
	 * `.ext`. Lists the tool in "Open with Tooli" and the share sheet for those files; the tool
	 * must read files through `onFiles()` from `~/lib/files`, which receives them.
	 */
	accepts?: string[];
	/**
	 * The tool opens several files at once (its `<FileDrop>` is `multiple`). "Continue with another
	 * tool" only offers such tools when there are several files to pass on.
	 */
	multiple?: boolean;
	/** Third-party libraries to credit on the tool page. */
	credits?: { name: string; url: string }[];
}

export interface Tool extends ToolMeta {
	slug: string;
}

export function defineTool(meta: ToolMeta): ToolMeta {
	return meta;
}
