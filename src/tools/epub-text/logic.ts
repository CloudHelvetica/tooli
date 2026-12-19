/**
 * Read an EPUB: its container points to the package (OPF), whose spine lists the chapters in
 * reading order. Chapters are XHTML, converted to Markdown with Turndown. DRM-protected books
 * can't be read. Pure apart from DecompressionStream (Node and browsers).
 */
import { XMLParser } from 'fast-xml-parser';
import { extract, readZip, type ByteSource, type ZipItem } from '~/lib/unzip';
import { htmlToMarkdown } from '../html-markdown/logic';

export interface EpubMeta {
	title: string;
	authors: string[];
	language: string;
	publisher: string;
	date: string;
	description: string;
}

export interface Chapter {
	title: string;
	href: string;
	markdown: string;
}

export interface Book {
	meta: EpubMeta;
	chapters: Chapter[];
}

const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@',
	removeNSPrefix: true,
	textNodeName: '#text',
	isArray: (name) =>
		['item', 'itemref', 'navPoint', 'li', 'creator', 'title', 'rootfile', 'meta', 'a', 'ol', 'nav'].includes(
			name,
		),
});

function text(node: unknown): string {
	if (node == null) return '';
	if (typeof node === 'string' || typeof node === 'number') return String(node).trim();
	if (Array.isArray(node)) return text(node[0]);
	if (typeof node === 'object') return text((node as Record<string, unknown>)['#text']);
	return '';
}

/** Resolve `href` relative to the file at `base` ("OEBPS/content.opf"). */
export function resolvePath(base: string, href: string): string {
	const clean = decodeURIComponent(href.split('#')[0]!.split('?')[0]!);
	const parts = base.split('/').slice(0, -1);
	for (const seg of clean.split('/')) {
		if (seg === '..') parts.pop();
		else if (seg !== '.' && seg !== '') parts.push(seg);
	}
	return parts.join('/');
}

const decoder = new TextDecoder();

export async function readEpub(source: ByteSource): Promise<Book> {
	let items: ZipItem[];
	try {
		items = (await readZip(source)).items;
	} catch {
		throw new Error("This isn't an EPUB file: it can't be opened as a ZIP archive.");
	}
	const byName = new Map(items.map((i) => [i.name, i]));
	const read = async (path: string) => {
		const item = byName.get(path) ?? items.find((i) => i.name.toLowerCase() === path.toLowerCase());
		if (!item) throw new Error(`The book is missing ${path}.`);
		return decoder.decode(await extract(source, item));
	};
	if (byName.has('META-INF/encryption.xml')) {
		const enc = await read('META-INF/encryption.xml');
		// Font obfuscation is allowed; anything else is DRM.
		if (/EncryptedData/.test(enc) && !/(?:obfuscation|font)/i.test(enc))
			throw new Error('This book is protected with DRM, so its text can’t be read.');
	}
	const container = parser.parse(await read('META-INF/container.xml'));
	const rootfile = container?.container?.rootfiles?.rootfile?.[0]?.['@full-path'] as string | undefined;
	if (!rootfile)
		throw new Error("This EPUB doesn't say where its contents are (no rootfile in container.xml).");
	const opf = parser.parse(await read(rootfile))?.package;
	if (!opf) throw new Error("This EPUB's package file can't be read.");

	const md = opf.metadata ?? {};
	const meta: EpubMeta = {
		title: text(md.title) || 'Untitled',
		authors: ((md.creator as unknown[]) ?? []).map(text).filter(Boolean),
		language: text(md.language),
		publisher: text(md.publisher),
		date: text(md.date),
		description: text(md.description).replace(/<[^>]+>/g, ''),
	};

	const manifest = new Map<string, { href: string; type: string; properties: string }>();
	for (const item of (opf.manifest?.item as Record<string, string>[]) ?? [])
		manifest.set(item['@id']!, {
			href: resolvePath(rootfile, item['@href'] ?? ''),
			type: item['@media-type'] ?? '',
			properties: item['@properties'] ?? '',
		});

	// Chapter titles from the table of contents: EPUB 3 nav, else EPUB 2 NCX.
	const titles = new Map<string, string>();
	const navItem = [...manifest.values()].find((m) => m.properties.split(/\s+/).includes('nav'));
	try {
		if (navItem) {
			const html = await read(navItem.href);
			for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
				const path = resolvePath(navItem.href, m[1]!);
				const title = m[2]!
					.replace(/<[^>]+>/g, '')
					.replace(/\s+/g, ' ')
					.trim();
				if (title && !titles.has(path)) titles.set(path, decodeEntities(title));
			}
		} else {
			const ncxId = opf.spine?.['@toc'] as string | undefined;
			const ncx =
				(ncxId && manifest.get(ncxId)) ||
				[...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
			if (ncx) {
				const doc = parser.parse(await read(ncx.href));
				const walk = (points: unknown[]) => {
					for (const p of points ?? []) {
						const point = p as Record<string, unknown>;
						const src = (point.content as Record<string, string> | undefined)?.['@src'];
						const label = text((point.navLabel as Record<string, unknown> | undefined)?.text);
						if (src && label) {
							const path = resolvePath(ncx.href, src);
							if (!titles.has(path)) titles.set(path, label);
						}
						walk(point.navPoint as unknown[]);
					}
				};
				walk(doc?.ncx?.navMap?.navPoint);
			}
		}
	} catch {
		// Titles are a nicety.
	}

	const chapters: Chapter[] = [];
	for (const ref of (opf.spine?.itemref as Record<string, string>[]) ?? []) {
		const item = manifest.get(ref['@idref'] ?? '');
		if (!item || !/html|xml/.test(item.type)) continue;
		const html = await read(item.href);
		const markdown = chapterMarkdown(html);
		if (!markdown.trim()) continue;
		const heading = /^#{1,3} (.+)$/m.exec(markdown)?.[1];
		chapters.push({
			title: titles.get(item.href) ?? heading ?? `Section ${chapters.length + 1}`,
			href: item.href,
			markdown,
		});
	}
	if (!chapters.length) throw new Error('No readable text was found in this book.');
	return { meta, chapters };
}

function decodeEntities(s: string): string {
	return s
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
		.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&');
}

/** A chapter's XHTML as Markdown: body only, images as their alt text, links to other chapters as text. */
export function chapterMarkdown(xhtml: string): string {
	const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(xhtml)?.[1] ?? xhtml;
	const html = body
		.replace(/<img\b[^>]*?alt="([^"]*)"[^>]*>/gi, (_, alt) => (alt ? `<em>(Picture: ${alt})</em>` : ''))
		.replace(/<(img|svg|image)\b[\s\S]*?(?:\/>|<\/\1>|>)/gi, '')
		.replace(/<a\b[^>]*href="(?!https?:|mailto:)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, '$1');
	return htmlToMarkdown(html);
}

/** The whole book as Markdown, with a title block. */
export function bookMarkdown(book: Book, chapters = book.chapters): string {
	const { meta } = book;
	const head = [`# ${meta.title}`];
	if (meta.authors.length) head.push(`_${meta.authors.join(', ')}_`);
	return [head.join('\n\n'), ...chapters.map((c) => demoteIfNeeded(c))].join('\n\n---\n\n') + '\n';
}

/** Keep chapter headings below the book's own # title. */
function demoteIfNeeded(chapter: Chapter): string {
	return chapter.markdown.replace(/^(#{1,5}) /gm, '#$1 ');
}

/** Markdown → readable plain text. */
export function markdownToText(md: string): string {
	return md
		.replace(/^```[^\n]*\n([\s\S]*?)```$/gm, '$1')
		.replace(/^#{1,6} (.+)$/gm, (_, h: string) => h.toUpperCase())
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/(\*\*|__)(.+?)\1/g, '$2')
		.replace(/(?<![\w*])[*_](?=\S)(.+?)(?<=\S)[*_](?![\w*])/g, '$1')
		.replace(/^\s*[-*+] {1,3}/gm, '• ')
		.replace(/^---$/gm, '* * *')
		.replace(/^> ?/gm, '')
		.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1')
		.replace(/\n{3,}/g, '\n\n');
}

export function wordCount(text: string): number {
	return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}
