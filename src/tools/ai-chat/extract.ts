/**
 * Turn attached files into plain text the model can read, with page (or slide, sheet, chapter)
 * boundaries for citations. Works without the DOM, except PDFs, which the page reads with pdf.js.
 */
import { extract, readZip, type ByteSource, type ZipItem } from '~/lib/unzip';
import { readEpub } from '../epub-text/logic';
import { decodeXml, openWorkbook, sheetTable, tableToCsv } from '../excel/logic';
import { htmlToMarkdown } from '../html-markdown/logic';
import type { Doc } from './logic';

export type FileKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'odf' | 'epub' | 'html' | 'image' | 'text';

const TEXT_EXTENSIONS =
	/\.(txt|md|markdown|mdx|rst|adoc|org|tex|csv|tsv|json|jsonl|ndjson|yaml|yml|toml|ini|cfg|conf|env|log|xml|svg|srt|vtt|eml|ics|vcf|sql|graphql|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|pl|r|lua|sh|bash|zsh|fish|ps1|bat|dockerfile|makefile|gradle|vue|svelte|astro|css|scss|less|ipynb|diff|patch)$/i;

/** What kind of file this is, from its name and type. */
export function fileKind(name: string, type: string): FileKind | undefined {
	const lower = name.toLowerCase();
	if (type === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
	if (lower.endsWith('.docx') || lower.endsWith('.docm')) return 'docx';
	if (lower.endsWith('.pptx')) return 'pptx';
	if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return 'xlsx';
	if (/\.(odt|odp|ods)$/.test(lower)) return 'odf';
	if (lower.endsWith('.epub')) return 'epub';
	if (/\.x?html?$/.test(lower)) return 'html';
	if (/^image\/(png|jpeg|webp|gif|bmp)$/.test(type) || /\.(png|jpe?g|webp|gif|bmp)$/.test(lower))
		return 'image';
	if (type.startsWith('text/') || TEXT_EXTENSIONS.test(lower) || /^(readme|license|changelog)/i.test(lower)) {
		return 'text';
	}
	if (/json|xml|javascript|yaml|csv|x-sh|x-python/.test(type)) return 'text';
	return undefined;
}

/** File types offered in the file picker. */
export const ACCEPT =
	'.pdf,.docx,.pptx,.xlsx,.odt,.odp,.ods,.epub,.html,.htm,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.eml,.srt,.vtt,.js,.ts,.py,.java,.go,.rs,.c,.cpp,.cs,.php,.rb,.sql,.sh,.css,.ipynb,text/*,image/png,image/jpeg,image/webp';

/** Decode bytes as text, refusing binary files (which would only confuse the model). */
export function decodeText(bytes: Uint8Array, name: string): string {
	const sample = bytes.subarray(0, 8192);
	let zeros = 0;
	for (const byte of sample) if (byte === 0) zeros++;
	if (zeros > 0 && !(bytes[0] === 0xff || bytes[0] === 0xfe)) {
		throw new Error(`${name} looks like a binary file, not text.`);
	}
	let encoding = 'utf-8';
	if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
	else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
	return new TextDecoder(encoding).decode(bytes).replace(/\r\n?/g, '\n');
}

/** A Jupyter notebook as text: its cells, without the outputs' images. */
function notebookText(json: string): string {
	try {
		const nb = JSON.parse(json) as { cells?: { cell_type: string; source: string | string[] }[] };
		if (!Array.isArray(nb.cells)) return json;
		return nb.cells
			.map((cell) => {
				const source = Array.isArray(cell.source) ? cell.source.join('') : String(cell.source ?? '');
				return cell.cell_type === 'code' ? '```\n' + source + '\n```' : source;
			})
			.join('\n\n');
	} catch {
		return json;
	}
}

/** Join page texts into one document, recording where each page starts. */
export function joinPages(name: string, texts: string[], pageLabel: string): Doc {
	let text = '';
	const pages: number[] = [];
	for (const page of texts) {
		if (text) text += '\n\n';
		pages.push(text.length);
		text += page.trim();
	}
	return { name, text, pages, pageLabel };
}

/** Text of an Office Open XML part: paragraphs, tabs, line breaks and table cells. */
export function ooxmlText(xml: string, ns: 'w' | 'a'): string {
	const pattern =
		ns === 'w'
			? /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<\/w:p>|<\/w:tc>|<\/w:tr>/g
			: /<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:br\b[^>]*\/>|<\/a:p>|<\/a:tc>|<\/a:tr>/g;
	let out = '';
	for (const match of xml.matchAll(pattern)) {
		const tag = match[0];
		if (match[1] !== undefined) out += decodeXml(match[1]);
		else if (tag.endsWith('tab/>')) out += '\t';
		else if (tag.includes(':br')) out += '\n';
		else if (tag.endsWith(':tc>')) out = out.replace(/\n$/, '') + ' | ';
		else if (tag.endsWith(':tr>')) out = out.replace(/ \| $/, '') + '\n';
		else out += '\n';
	}
	return out
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/** Text of an OpenDocument content.xml: paragraphs, headings, spaces, tabs and line breaks. */
export function odfText(xml: string): string {
	const body = xml.replace(/<office:annotation\b[\s\S]*?<\/office:annotation>/g, '');
	let out = '';
	const pattern =
		/<text:s(?:\s+text:c="(\d+)")?\s*\/>|<text:tab\s*\/>|<text:line-break\s*\/>|<\/text:(?:p|h)>|<\/table:table-cell>|<\/table:table-row>|<[^>]+>|([^<]+)/g;
	for (const match of body.matchAll(pattern)) {
		const tag = match[0];
		if (match[2] !== undefined) out += decodeXml(match[2]);
		else if (tag.startsWith('<text:s')) out += ' '.repeat(Number(match[1] ?? 1));
		else if (tag.startsWith('<text:tab')) out += '\t';
		else if (tag.startsWith('<text:line-break') || /^<\/text:(p|h)>$/.test(tag)) out += '\n';
		else if (tag === '</table:table-cell>') out = out.replace(/\n$/, '') + ' | ';
		else if (tag === '</table:table-row>') out = out.replace(/ \| $/, '') + '\n';
	}
	return out.replace(/\n{3,}/g, '\n\n').trim();
}

async function zipParts(source: ByteSource, what: string) {
	let items: ZipItem[];
	try {
		items = (await readZip(source)).items;
	} catch {
		throw new Error(`This isn't a valid ${what} file.`);
	}
	const decoder = new TextDecoder();
	const read = async (item: ZipItem) => decoder.decode(await extract(source, item));
	return { items, read };
}

const byNumber = (re: RegExp) => (a: ZipItem, b: ZipItem) =>
	Number(re.exec(a.name)?.[1] ?? 0) - Number(re.exec(b.name)?.[1] ?? 0);

/** Read a file that isn't a PDF or image into a document. */
export async function extractDoc(
	name: string,
	kind: Exclude<FileKind, 'pdf' | 'image'>,
	source: ByteSource & { size?: number },
	bytes: () => Promise<Uint8Array>,
): Promise<Doc> {
	switch (kind) {
		case 'docx': {
			const { items, read } = await zipParts(source, 'Word');
			const main = items.find((i) => i.name === 'word/document.xml');
			if (!main) throw new Error(`${name} has no document body (word/document.xml).`);
			const parts = [await read(main)];
			// Footnotes and endnotes after the body.
			for (const extra of ['word/footnotes.xml', 'word/endnotes.xml']) {
				const item = items.find((i) => i.name === extra);
				if (item) parts.push(await read(item));
			}
			return {
				name,
				text: parts
					.map((xml) => ooxmlText(xml, 'w'))
					.filter(Boolean)
					.join('\n\n'),
			};
		}
		case 'pptx': {
			const { items, read } = await zipParts(source, 'PowerPoint');
			const order = byNumber(/slide(\d+)\.xml$/);
			const slides = items.filter((i) => /^ppt\/slides\/slide\d+\.xml$/.test(i.name)).sort(order);
			const notes = new Map(
				items
					.filter((i) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(i.name))
					.map((i) => [Number(/(\d+)\.xml$/.exec(i.name)![1]), i]),
			);
			const texts: string[] = [];
			for (const slide of slides) {
				const number = Number(/(\d+)\.xml$/.exec(slide.name)![1]);
				let text = ooxmlText(await read(slide), 'a');
				const note = notes.get(number);
				if (note) {
					const noteText = ooxmlText(await read(note), 'a')
						.replace(/^\d+$/m, '')
						.trim();
					if (noteText) text += `\n\nSpeaker notes: ${noteText}`;
				}
				texts.push(text);
			}
			return joinPages(name, texts, 'slide');
		}
		case 'xlsx': {
			const book = await openWorkbook(source);
			const texts: string[] = [];
			for (const [index, info] of book.sheets.entries()) {
				if (info.kind !== 'worksheet') continue;
				const table = sheetTable(await book.readSheet(index), { values: 'display' });
				if (!table.rows.length) continue;
				texts.push(`Sheet: ${info.name}\n${tableToCsv(table, { values: 'display' })}`);
			}
			return joinPages(name, texts, 'sheet');
		}
		case 'odf': {
			const { items, read } = await zipParts(source, 'OpenDocument');
			const content = items.find((i) => i.name === 'content.xml');
			if (!content) throw new Error(`${name} has no content.xml.`);
			return { name, text: odfText(await read(content)) };
		}
		case 'epub': {
			const book = await readEpub(source);
			const texts = book.chapters.map((chapter) => chapter.markdown);
			return joinPages(name, texts, 'chapter');
		}
		case 'html':
			return { name, text: htmlToMarkdown(decodeText(await bytes(), name)) };
		case 'text': {
			const text = decodeText(await bytes(), name);
			return { name, text: name.toLowerCase().endsWith('.ipynb') ? notebookText(text) : text };
		}
	}
}
