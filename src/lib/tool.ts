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

export const CATEGORIES = {
	encoding: { label: 'Encode & Decode', icon: 'binary' },
	data: { label: 'Data & Formats', icon: 'braces' },
	text: { label: 'Text', icon: 'type' },
	crypto: { label: 'Crypto & Security', icon: 'shield-check' },
	generators: { label: 'Generators', icon: 'sparkles' },
	web: { label: 'Web & Network', icon: 'globe' },
	time: { label: 'Date & Time', icon: 'clock' },
	files: { label: 'Files & Images', icon: 'file-image' },
	pdf: { label: 'PDF', icon: 'file-text' },
} as const;

export type CategoryId = keyof typeof CATEGORIES;

export interface ToolMeta {
	/** Display name, e.g. "Base64". */
	title: string;
	/** One sentence shown on cards, the tool page and in <meta description>. */
	description: string;
	/** A Lucide icon name (https://lucide.dev/icons), e.g. "braces". */
	icon: string;
	category: CategoryId;
	/** Extra search terms for the command palette. */
	keywords?: string[];
	/**
	 * Set when the tool talks to the network (e.g. DNS lookups). Shown to the
	 * user instead of the default "runs locally" badge. Describe who receives what.
	 */
	network?: string;
	/** Third-party libraries to credit on the tool page. */
	credits?: { name: string; url: string }[];
}

export interface Tool extends ToolMeta {
	slug: string;
}

export function defineTool(meta: ToolMeta): ToolMeta {
	return meta;
}
