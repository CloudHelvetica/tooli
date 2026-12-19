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

/** In the order they appear on the home page and in the sidebar: the most used first. */
export const CATEGORIES = {
	pdf: { label: 'PDF', icon: 'file-text' },
	files: { label: 'Images & Files', icon: 'file-image' },
	media: { label: 'Audio & Video', icon: 'clapperboard' },
	data: { label: 'Data & Formats', icon: 'braces' },
	text: { label: 'Text', icon: 'type' },
	crypto: { label: 'Crypto & Security', icon: 'shield-check' },
	generators: { label: 'Generators', icon: 'sparkles' },
	encoding: { label: 'Encode & Decode', icon: 'binary' },
	web: { label: 'Web & Network', icon: 'globe' },
	time: { label: 'Date & Time', icon: 'clock' },
	labs: { label: 'Experimental', icon: 'flask-conical' },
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
