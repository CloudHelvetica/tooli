/**
 * "Continue with another tool": which tools can open the files a tool has just made, most useful
 * first. Pure: no DOM. The page side is `offerNext()` in ~/lib/offer-next with `<NextTools />`.
 */
import { accepts, typeOf, type FileLike } from './accepts';

export interface NextCandidate {
	slug: string;
	/** The tool's `accepts` list from meta.ts. */
	accepts?: readonly string[];
	/** Opens several files at once. */
	multiple?: boolean;
}

/**
 * The order next steps are suggested in, among the tools that can open the files. Tools not
 * listed come after these, in the order given (the registry's: by title).
 */
export const NEXT_ORDER: readonly string[] = [
	// PDFs: finishing touches first, then reworking pages, then converting away from PDF.
	'pdf-compress',
	'pdf-page-numbers',
	'pdf-watermark',
	'pdf-merge',
	'pdf-split',
	'pdf-rotate',
	'pdf-fill-sign',
	'pdf-redact',
	'pdf-metadata',
	'pdf-n-up',
	'pdf-to-images',
	'pdf-to-text',
	// Images.
	'images-to-pdf',
	'image-convert',
	'exif-strip',
	'image-redact',
	'heic-to-jpg',
	// Archives, text and certificates.
	'zip-viewer',
	'secret-scan',
	'cert-decoder',
];

/** Pairs of tools that undo each other: right after one, the other goes last. */
const UNDOES: Record<string, string> = {
	'pdf-to-images': 'images-to-pdf',
	'images-to-pdf': 'pdf-to-images',
};

/** How many suggestions show before "More". */
export const SHOWN = 6;

/** Tools that open any file (`*\/*`), such as the file type detector: no use on a file Tooli made. */
export function isCatchAll(tool: NextCandidate): boolean {
	return tool.accepts?.some((p) => p.trim() === '*/*' || p.trim() === '*') ?? false;
}

export interface NextOptions {
	/** Slugs to leave out, such as the tool that made the files. */
	exclude?: readonly string[];
	/** The tool that made the files, whose undoing tool goes last. Default: the first `exclude`. */
	from?: string;
	/** How many to show before "More". Default `SHOWN`. */
	limit?: number;
}

export interface NextTools<T> {
	shown: T[];
	more: T[];
}

/**
 * The tools that can open every one of `files`, best first, split into those to show and those
 * behind "More". With several files, only tools that open several files at once qualify.
 */
export function nextTools<T extends NextCandidate>(
	tools: readonly T[],
	files: readonly FileLike[],
	options: NextOptions = {},
): NextTools<T> {
	const exclude = new Set(options.exclude ?? []);
	const from = options.from ?? options.exclude?.[0];
	const undoing = from ? UNDOES[from] : undefined;
	const limit = options.limit ?? SHOWN;
	if (!files.length) return { shown: [], more: [] };

	const rank = (tool: T): number => {
		if (tool.slug === undoing) return NEXT_ORDER.length + 1;
		const index = NEXT_ORDER.indexOf(tool.slug);
		return index === -1 ? NEXT_ORDER.length : index;
	};
	const fit = tools
		.map((tool, index) => ({ tool, index }))
		.filter(({ tool }) => {
			if (exclude.has(tool.slug) || !tool.accepts?.length || isCatchAll(tool)) return false;
			if (files.length > 1 && !tool.multiple) return false;
			return files.every((file) => accepts(tool.accepts!, file));
		})
		.sort((a, b) => rank(a.tool) - rank(b.tool) || a.index - b.index)
		.map(({ tool }) => tool);
	return { shown: fit.slice(0, limit), more: fit.slice(limit) };
}

/** What the files are, for "Continue with …": the name of one file, or "the 3 PDFs". */
export function describeFiles(files: readonly FileLike[]): string {
	if (files.length === 1) return files[0]!.name;
	const types = files.map((file) => typeOf(file));
	const noun = types.every((type) => type === 'application/pdf')
		? 'PDFs'
		: types.every((type) => type.startsWith('image/'))
			? 'images'
			: 'files';
	return `the ${files.length} ${noun}`;
}
