/**
 * The document converter's formats and the options it hands pandoc. Pure: no DOM, no WebAssembly.
 */

export interface InputFormat {
	id: string;
	label: string;
	/** Pandoc's reader name. */
	reader: string;
	extensions: string[];
	/** Read from a file pandoc unpacks (DOCX, ODT, EPUB) rather than from text. */
	binary?: boolean;
}

export const INPUTS: InputFormat[] = [
	{ id: 'docx', label: 'Word (.docx)', reader: 'docx', extensions: ['docx'], binary: true },
	{ id: 'odt', label: 'OpenDocument (.odt)', reader: 'odt', extensions: ['odt'], binary: true },
	{ id: 'epub', label: 'EPUB', reader: 'epub', extensions: ['epub'], binary: true },
	{
		id: 'markdown',
		label: 'Markdown',
		reader: 'markdown',
		extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'],
	},
	{ id: 'gfm', label: 'GitHub Markdown', reader: 'gfm', extensions: [] },
	{ id: 'html', label: 'HTML', reader: 'html', extensions: ['html', 'htm', 'xhtml'] },
	{ id: 'latex', label: 'LaTeX', reader: 'latex', extensions: ['tex', 'latex', 'ltx'] },
	{ id: 'rst', label: 'reStructuredText', reader: 'rst', extensions: ['rst', 'rest'] },
	{ id: 'org', label: 'Org mode', reader: 'org', extensions: ['org'] },
	{ id: 'rtf', label: 'Rich Text (.rtf)', reader: 'rtf', extensions: ['rtf'] },
	{ id: 'typst', label: 'Typst', reader: 'typst', extensions: ['typ'] },
	{ id: 'asciidoc', label: 'AsciiDoc', reader: 'asciidoc', extensions: ['adoc', 'asciidoc', 'asc'] },
	{ id: 'mediawiki', label: 'MediaWiki', reader: 'mediawiki', extensions: ['wiki', 'mediawiki'] },
	{ id: 'textile', label: 'Textile', reader: 'textile', extensions: ['textile'] },
	{ id: 'docbook', label: 'DocBook', reader: 'docbook', extensions: ['dbk', 'docbook', 'xml'] },
	{ id: 'ipynb', label: 'Jupyter notebook', reader: 'ipynb', extensions: ['ipynb'] },
	{ id: 'fb2', label: 'FictionBook', reader: 'fb2', extensions: ['fb2'] },
	{ id: 'opml', label: 'OPML outline', reader: 'opml', extensions: ['opml'] },
	{ id: 'csv', label: 'CSV table', reader: 'csv', extensions: ['csv'] },
	{ id: 'tsv', label: 'TSV table', reader: 'tsv', extensions: ['tsv', 'tab'] },
];

export interface OutputFormat {
	id: string;
	label: string;
	/** Pandoc's writer name; PDF goes through Typst. */
	writer: string;
	extension: string;
	mime: string;
	/** Written to a file (zip-based or other binary formats) rather than to text. */
	binary?: boolean;
	/** A whole document with its header (HTML <head>, LaTeX preamble) rather than a fragment. */
	standalone?: boolean;
}

export const OUTPUTS: OutputFormat[] = [
	{
		id: 'pdf',
		label: 'PDF',
		writer: 'typst',
		extension: 'pdf',
		mime: 'application/pdf',
		binary: true,
		standalone: true,
	},
	{
		id: 'docx',
		label: 'Word (.docx)',
		writer: 'docx',
		extension: 'docx',
		mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		binary: true,
	},
	{
		id: 'odt',
		label: 'OpenDocument (.odt)',
		writer: 'odt',
		extension: 'odt',
		mime: 'application/vnd.oasis.opendocument.text',
		binary: true,
	},
	{
		id: 'pptx',
		label: 'PowerPoint slides (.pptx)',
		writer: 'pptx',
		extension: 'pptx',
		mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
		binary: true,
	},
	{
		id: 'epub',
		label: 'EPUB e-book',
		writer: 'epub3',
		extension: 'epub',
		mime: 'application/epub+zip',
		binary: true,
	},
	{
		id: 'html',
		label: 'HTML (single file)',
		writer: 'html5',
		extension: 'html',
		mime: 'text/html',
		standalone: true,
	},
	{ id: 'gfm', label: 'Markdown (GitHub)', writer: 'gfm', extension: 'md', mime: 'text/markdown' },
	{ id: 'markdown', label: 'Markdown (pandoc)', writer: 'markdown', extension: 'md', mime: 'text/markdown' },
	{
		id: 'latex',
		label: 'LaTeX',
		writer: 'latex',
		extension: 'tex',
		mime: 'application/x-tex',
		standalone: true,
	},
	{ id: 'typst', label: 'Typst', writer: 'typst', extension: 'typ', mime: 'text/plain', standalone: true },
	{ id: 'rst', label: 'reStructuredText', writer: 'rst', extension: 'rst', mime: 'text/x-rst' },
	{ id: 'asciidoc', label: 'AsciiDoc', writer: 'asciidoc', extension: 'adoc', mime: 'text/asciidoc' },
	{ id: 'org', label: 'Org mode', writer: 'org', extension: 'org', mime: 'text/plain' },
	{ id: 'mediawiki', label: 'MediaWiki', writer: 'mediawiki', extension: 'wiki', mime: 'text/plain' },
	{ id: 'jira', label: 'Jira / Confluence wiki', writer: 'jira', extension: 'txt', mime: 'text/plain' },
	{
		id: 'rtf',
		label: 'Rich Text (.rtf)',
		writer: 'rtf',
		extension: 'rtf',
		mime: 'application/rtf',
		standalone: true,
	},
	{ id: 'plain', label: 'Plain text', writer: 'plain', extension: 'txt', mime: 'text/plain' },
];

export const inputById = (id: string) => INPUTS.find((f) => f.id === id);
export const outputById = (id: string) => OUTPUTS.find((f) => f.id === id);

/** The input format for a file name, if pandoc reads it. */
export function detectInput(name: string): InputFormat | undefined {
	const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
	return ext ? INPUTS.find((f) => f.extensions.includes(ext)) : undefined;
}

/** Every extension the converter opens, for the file picker. */
export const ACCEPT = INPUTS.flatMap((f) => f.extensions.map((e) => `.${e}`));

export interface ConvertOptions {
	toc: boolean;
	numberSections: boolean;
	/** PDF only. */
	paper: 'a4' | 'us-letter';
	fontSize: '10pt' | '11pt' | '12pt';
}

/** Pandoc options (as in a defaults file) for one conversion. */
export function pandocOptions(
	input: InputFormat,
	output: OutputFormat,
	options: ConvertOptions,
	inputFile: string | undefined,
	outputFile: string,
): Record<string, unknown> {
	const result: Record<string, unknown> = { from: input.reader, to: output.writer };
	if (inputFile) result['input-files'] = [inputFile];
	if (output.standalone || output.binary) result.standalone = true;
	if (output.binary && output.id !== 'pdf') result['output-file'] = outputFile;
	if (options.toc) result['table-of-contents'] = true;
	if (options.numberSections) result['number-sections'] = true;
	// Keep images: pull them out so Typst (PDF) and the ZIP of a text format can include them.
	if (output.id === 'html') result['embed-resources'] = true;
	else if (!output.binary || output.id === 'pdf') result['extract-media'] = 'media';
	if (output.id === 'pdf') {
		result.variables = {
			papersize: options.paper,
			fontsize: options.fontSize,
			'section-numbering': options.numberSections ? '1.1' : undefined,
		};
		if (!options.numberSections) delete (result.variables as Record<string, unknown>)['section-numbering'];
	}
	return result;
}

/** Image formats Typst can draw. */
const TYPST_IMAGES = /\.(png|jpe?g|gif|svg|webp)$/i;

/**
 * Typst source with every image it can't load (not among `available`, or a format Typst can't
 * draw, such as EMF from Word) pointed at `placeholder`, so one missing picture doesn't stop the
 * whole PDF. Returns the source and the paths replaced.
 */
export function replaceMissingImages(
	source: string,
	available: Set<string>,
	placeholder: string,
): { source: string; missing: string[] } {
	const missing = new Set<string>();
	const out = source.replace(/\bimage\("((?:[^"\\]|\\.)*)"/g, (match, raw: string) => {
		const path = raw.replace(/\\(.)/g, '$1');
		const normalized = path.replace(/^\.?\//, '');
		if (available.has(normalized) && TYPST_IMAGES.test(normalized)) return match;
		missing.add(path);
		return `image("${placeholder}"`;
	});
	return { source: out, missing: [...missing] };
}

/** The first meaningful lines of pandoc's stderr, as a sentence for the page. */
export function explainPandocError(stderr: string, input: InputFormat): string {
	const text = stderr.replace(/\[WASI std\w+\]\s*/g, '').trim();
	if (/couldn't unpack (docx|odt|epub)|not enough bytes|Did not find end of central directory/i.test(text))
		return `This file isn’t a valid ${input.label} document.`;
	const lines = text.split('\n').map((l) => l.trim());
	const at = Math.max(
		0,
		lines.findIndex((l) => /error|fail|unknown|couldn/i.test(l)),
	);
	// Pandoc puts the reason on the line after "Error at … (line 2, column 2):".
	const line = [lines[at], lines[at].endsWith(':') ? lines[at + 1] : ''].filter(Boolean).join(' ');
	return line ? `Pandoc: ${line.replace(/^ERROR:\s*/i, '')}` : 'The document couldn’t be converted.';
}
