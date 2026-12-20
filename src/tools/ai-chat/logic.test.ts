import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bytesSource } from '~/lib/unzip';
import { createZip } from '~/lib/zip';
import { decodeText, extractDoc, fileKind, joinPages, odfText, ooxmlText } from './extract';
import {
	batchNotes,
	buildIndex,
	chatMarkdown,
	chatTitle,
	chunkDocs,
	chunkSource,
	citations,
	estimateTokens,
	filesInstruction,
	fitHistory,
	formatPassages,
	gpuAdvice,
	isEmptyNote,
	pageAt,
	planParts,
	prefillChunk,
	selectContext,
	splitText,
	splitThinking,
	terms,
	userTurn,
	type Doc,
} from './logic';
import { MODELS } from './models';

const enc = new TextEncoder();

const lorem = (n: number, word = 'filler') =>
	Array.from({ length: n }, (_, i) => `Sentence ${i} has some ${word} words in it.`).join(' ');

describe('splitText', () => {
	it('keeps short text whole', () => {
		expect(splitText('Hello there.')).toEqual([{ start: 0, end: 12 }]);
	});

	it('covers long text in order, without overlaps, splitting at sentence or paragraph breaks', () => {
		const text = `${lorem(200)}\n\n${lorem(200, 'other')}`;
		const spans = splitText(text, 100);
		expect(spans.length).toBeGreaterThan(10);
		for (const [i, span] of spans.entries()) {
			expect(span.end - span.start).toBeLessThanOrEqual(320);
			if (i) expect(span.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
			const piece = text.slice(span.start, span.end);
			expect(piece).toBe(piece.trim());
			// Ends at a sentence end unless a sentence is longer than the span.
			expect(piece.endsWith('.')).toBe(true);
		}
		// Nothing but whitespace is lost.
		const joined = spans.map((s) => text.slice(s.start, s.end)).join('');
		expect(joined.replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
	});

	it('splits text with no breaks at all', () => {
		const spans = splitText('x'.repeat(1000), 50);
		expect(spans.map((s) => s.end - s.start).reduce((a, b) => a + b)).toBe(1000);
	});

	it('ignores blank text', () => {
		expect(splitText('  \n\n  ')).toEqual([]);
	});
});

describe('estimateTokens', () => {
	it('counts about one token per 3 characters of English and one per CJK character', () => {
		expect(estimateTokens('a'.repeat(320))).toBe(100);
		expect(estimateTokens('日本語の文章')).toBe(6);
		expect(estimateTokens('')).toBe(0);
	});
});

describe('pageAt', () => {
	it('finds the page an offset is on', () => {
		const pages = [0, 100, 250];
		expect(pageAt(pages, 0)).toBe(1);
		expect(pageAt(pages, 99)).toBe(1);
		expect(pageAt(pages, 100)).toBe(2);
		expect(pageAt(pages, 1000)).toBe(3);
		expect(pageAt(undefined, 5)).toBeUndefined();
	});
});

describe('terms', () => {
	it('lower-cases, strips accents and common words, and stems plurals', () => {
		expect(terms('The Invoices were PAID to Café Zoë')).toEqual(['invoice', 'paid', 'cafe', 'zoe']);
		expect(terms('running jumped')).toEqual(['run', 'jump']);
		expect(terms('invoice boxes status')).toEqual(['invoice', 'box', 'status']);
		expect(terms('version 2.5.1 and ACME-42')).toEqual(['version', '2.5.1', 'acme-42']);
	});

	it('indexes CJK text as character pairs', () => {
		expect(terms('東京都')).toEqual(['東京', '京都']);
	});
});

const docs: Doc[] = [
	{
		name: 'contract.pdf',
		text: `${lorem(80)}\n\nThe termination notice period is ninety days, given in writing.\n\n${lorem(80)}`,
		pages: [0, 3000],
	},
	{ name: 'notes.txt', text: `Meeting notes. ${lorem(60, 'meeting')} The budget for 2027 is 40,000 euros.` },
];

describe('chunkDocs and search', () => {
	const chunks = chunkDocs(docs, 120);
	const index = buildIndex(chunks);

	it('numbers passages across files and records their pages', () => {
		expect(chunks[0]!.n).toBe(1);
		expect(chunks.map((c) => c.n)).toEqual(chunks.map((_, i) => i + 1));
		expect(chunks.some((c) => c.doc === 1)).toBe(true);
		expect(chunks.find((c) => c.start >= 3000 && c.doc === 0)?.page).toBe(2);
		expect(chunks.find((c) => c.doc === 1)?.page).toBeUndefined();
	});

	it('ranks the passage that answers the question first', () => {
		const [top] = index.search('How long is the notice period for termination?');
		expect(top!.chunk.text).toContain('ninety days');
		const [budget] = index.search('what is the budget');
		expect(budget!.chunk.text).toContain('40,000 euros');
	});

	it('finds nothing for words not in the files', () => {
		expect(index.search('zebra xylophone')).toEqual([]);
	});

	it('describes where a passage comes from', () => {
		const second = chunks.find((c) => c.doc === 0 && c.page === 2)!;
		expect(chunkSource(second, docs)).toBe('contract.pdf, page 2');
		expect(
			chunkSource(
				chunks.find((c) => c.doc === 1)!,
				docs,
			),
		).toBe('notes.txt');
		expect(formatPassages([chunks[0]!], docs)).toMatch(/^\[1\] \(contract\.pdf, page 1\)\nSentence 0/);
	});
});

describe('selectContext', () => {
	const chunks = chunkDocs(docs, 120);
	const index = buildIndex(chunks);
	const total = chunks.reduce((a, c) => a + c.tokens, 0);

	it('includes everything when it fits', () => {
		const selection = selectContext(chunks, index, 'anything', total);
		expect(selection.mode).toBe('all');
		expect(selection.chunks).toHaveLength(chunks.length);
	});

	it('picks matching passages within the budget, in reading order', () => {
		const selection = selectContext(chunks, index, 'termination notice period', 400);
		expect(selection.mode).toBe('search');
		expect(selection.tokens).toBeLessThanOrEqual(400);
		expect(selection.chunks.some((c) => c.text.includes('ninety days'))).toBe(true);
		const ns = selection.chunks.map((c) => c.n);
		expect(ns).toEqual([...ns].sort((a, b) => a - b));
	});

	it('uses the previous question for follow-ups', () => {
		const selection = selectContext(chunks, index, 'and how is it given?', 200, 'termination notice period');
		expect(selection.chunks.some((c) => c.text.includes('ninety days'))).toBe(true);
	});

	it('spreads passages through the files when nothing matches', () => {
		const selection = selectContext(chunks, index, 'summarise', 500);
		expect(selection.mode).toBe('sample');
		expect(selection.tokens).toBeLessThanOrEqual(500);
		// The first passage of each file is always there.
		expect(selection.chunks[0]!.n).toBe(1);
		expect(selection.chunks.some((c) => c.doc === 1)).toBe(true);
	});
});

describe('prompts', () => {
	it('explains how the files were used', () => {
		expect(filesInstruction(docs, 'all')).toContain('full text');
		expect(filesInstruction(docs, 'search')).toContain('best match');
		expect(filesInstruction(docs, 'notes')).toContain('notes');
		expect(filesInstruction(docs, 'all')).toContain('contract.pdf, notes.txt');
	});

	it('puts passages before the question', () => {
		expect(userTurn('Why?', '[1] (a)\ntext')).toBe('<files>\n[1] (a)\ntext\n</files>\n\nWhy?');
		expect(userTurn('Why?', '')).toBe('Why?');
	});
});

describe('fitHistory', () => {
	const history = [
		{ role: 'user' as const, content: 'first question' },
		{ role: 'assistant' as const, content: 'a'.repeat(600) },
		{ role: 'user' as const, content: 'second question' },
		{ role: 'assistant' as const, content: 'short answer' },
	];

	it('keeps everything that fits', () => {
		expect(fitHistory(history, 10_000)).toHaveLength(4);
	});

	it('drops the oldest turns first and never starts with an answer', () => {
		const kept = fitHistory(history, 50);
		expect(kept.map((m) => m.content)).toEqual(['second question', 'short answer']);
		expect(fitHistory(history, 5)).toEqual([]);
	});
});

describe('Read everything', () => {
	const chunks = chunkDocs(docs, 120);

	it('splits the files into parts within the budget, in order', () => {
		const parts = planParts(chunks, 300);
		expect(parts.flat()).toEqual(chunks);
		for (const part of parts) {
			const tokens = part.reduce((a, c) => a + c.tokens, 0);
			expect(part.length === 1 || tokens <= 300).toBe(true);
		}
	});

	it('recognises empty notes', () => {
		expect(isEmptyNote('NOTHING')).toBe(true);
		expect(isEmptyNote('**Nothing.**')).toBe(true);
		expect(isEmptyNote('')).toBe(true);
		expect(isEmptyNote('Nothing about X, but the budget is 40k [3]')).toBe(false);
	});

	it('batches notes to fit', () => {
		const batches = batchNotes(['a'.repeat(300), 'b'.repeat(300), 'c'.repeat(300)], 200);
		expect(batches).toHaveLength(3);
		expect(batchNotes(['x', 'y'], 200)).toEqual([['x', 'y']]);
	});
});

describe('splitThinking', () => {
	it('separates reasoning from the answer', () => {
		expect(splitThinking('<think>\nhmm\n</think>\n\nYes.')).toEqual({
			thinking: 'hmm',
			answer: 'Yes.',
			thinkingDone: true,
		});
	});

	it('handles the opening tag being in the prompt', () => {
		expect(splitThinking('let me see</think>Answer', true)).toEqual({
			thinking: 'let me see',
			answer: 'Answer',
			thinkingDone: true,
		});
		expect(splitThinking('still going', true)).toEqual({
			thinking: 'still going',
			answer: '',
			thinkingDone: false,
		});
	});

	it('leaves plain answers alone', () => {
		expect(splitThinking('Just an answer')).toEqual({
			thinking: '',
			answer: 'Just an answer',
			thinkingDone: true,
		});
	});
});

describe('citations', () => {
	it('finds cited passage numbers that exist', () => {
		const known = new Set([1, 2, 3, 4, 5, 12]);
		expect(citations('See [3] and [12], also [99].', known)).toEqual([3, 12]);
		expect(citations('Ranges [2-4] and lists [1, 5]', known)).toEqual([1, 2, 3, 4, 5]);
		expect(citations('No refs [a]', known)).toEqual([]);
	});
});

describe('chat helpers', () => {
	it('titles a chat from its first question', () => {
		expect(chatTitle('  What is   this? ')).toBe('What is this?');
		expect(chatTitle('Please summarise the attached quarterly report and list the key risks')).toBe(
			'Please summarise the attached quarterly report…',
		);
	});

	it('exports the conversation as Markdown', () => {
		const md = chatMarkdown(
			'Budget',
			[
				{ role: 'user', content: 'What is the budget?' },
				{ role: 'assistant', content: '40,000 euros [3].', model: 'Qwen3.5 0.8B' },
			],
			docs,
		);
		expect(md).toBe(
			'# Budget\n\nFiles: contract.pdf, notes.txt\n\n## You\n\nWhat is the budget?\n\n## AI (Qwen3.5 0.8B)\n\n40,000 euros [3].\n',
		);
	});
});

describe('models', () => {
	it('gives every downloadable model weight types and a size', () => {
		for (const model of MODELS) {
			if (!model.repo) continue;
			expect(model.gpu).toBeDefined();
			expect(model.gpuBytes).toBeGreaterThan(100e6);
			// The decoder is never quantized with a type the CPU build can't run.
			if (model.cpu) expect(Object.values(model.cpu)).not.toContain('q4f16');
		}
	});
});

describe('file reading', () => {
	it('recognises file kinds', () => {
		expect(fileKind('a.PDF', '')).toBe('pdf');
		expect(fileKind('a.docx', '')).toBe('docx');
		expect(fileKind('deck.pptx', '')).toBe('pptx');
		expect(fileKind('book.epub', '')).toBe('epub');
		expect(fileKind('main.rs', '')).toBe('text');
		expect(fileKind('photo.jpg', 'image/jpeg')).toBe('image');
		expect(fileKind('README', '')).toBe('text');
		expect(fileKind('thing.bin', 'application/octet-stream')).toBeUndefined();
	});

	it('decodes text and refuses binary files', () => {
		expect(decodeText(enc.encode('a\r\nb'), 'x.txt')).toBe('a\nb');
		expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0]), 'x.txt')).toBe('hi');
		expect(() => decodeText(new Uint8Array([1, 0, 2, 0, 3]), 'x.txt')).toThrow(/binary/);
	});

	it('joins pages and records where they start', () => {
		expect(joinPages('a.pdf', [' one ', 'two'], 'page')).toEqual({
			name: 'a.pdf',
			text: 'one\n\ntwo',
			pages: [0, 5],
			pageLabel: 'page',
		});
	});

	it('reads Word XML paragraphs, tabs, breaks and tables', () => {
		const xml =
			'<w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">world &amp; co</w:t></w:r></w:p>' +
			'<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
			'<w:p><w:r><w:t>Line</w:t><w:br/><w:t>two</w:t></w:r></w:p></w:body>';
		expect(ooxmlText(xml, 'w')).toBe('Hello\tworld & co\nA | B\nLine\ntwo');
	});

	it('reads OpenDocument text', () => {
		const xml =
			'<office:text><text:h>Title</text:h><text:p>a<text:s text:c="2"/>b<text:tab/>c</text:p><text:p>x<text:line-break/>y</text:p></office:text>';
		expect(odfText(xml)).toBe('Title\na  b\tc\nx\ny');
	});

	it('reads a real .docx', async () => {
		const bytes = new Uint8Array(
			readFileSync(new URL('../../../public/samples/sample.docx', import.meta.url)),
		);
		const doc = await extractDoc('sample.docx', 'docx', bytesSource(bytes), async () => bytes);
		expect(doc.text.length).toBeGreaterThan(20);
		expect(doc.text).not.toMatch(/<w:/);
	});

	it('reads slides with speaker notes, in slide order', async () => {
		const slide = (text: string) =>
			enc.encode(`<p:sld><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sld>`);
		const zip = createZip([
			{ name: 'ppt/slides/slide10.xml', data: slide('Ten') },
			{ name: 'ppt/slides/slide2.xml', data: slide('Two') },
			{ name: 'ppt/slides/slide1.xml', data: slide('One') },
			{ name: 'ppt/notesSlides/notesSlide2.xml', data: slide('Say hello') },
		]);
		const doc = await extractDoc('deck.pptx', 'pptx', bytesSource(zip), async () => zip);
		expect(doc.text).toBe('One\n\nTwo\n\nSpeaker notes: Say hello\n\nTen');
		expect(doc.pageLabel).toBe('slide');
		expect(doc.pages).toHaveLength(3);
	});

	it('reads spreadsheets sheet by sheet', async () => {
		const bytes = new Uint8Array(readFileSync(new URL('../excel/fixtures/openpyxl.xlsx', import.meta.url)));
		const doc = await extractDoc('book.xlsx', 'xlsx', bytesSource(bytes), async () => bytes);
		expect(doc.text).toMatch(/^Sheet: /);
		expect(doc.pageLabel).toBe('sheet');
	});

	it('turns notebooks and HTML into readable text', async () => {
		const nb = enc.encode(
			JSON.stringify({
				cells: [
					{ cell_type: 'markdown', source: ['# Title'] },
					{ cell_type: 'code', source: 'x = 1' },
				],
			}),
		);
		const doc = await extractDoc('a.ipynb', 'text', bytesSource(nb), async () => nb);
		expect(doc.text).toBe('# Title\n\n```\nx = 1\n```');
		const html = enc.encode('<h1>Hi</h1><p>Some <b>bold</b> text</p><script>x()</script>');
		const page = await extractDoc('a.html', 'html', bytesSource(html), async () => html);
		expect(page.text).toContain('# Hi');
		expect(page.text).toContain('**bold**');
		expect(page.text).not.toContain('x()');
	});
});

describe('prefillChunk', () => {
	it('reads long prompts in smaller pieces, within limits', () => {
		expect(prefillChunk(1000)).toBe(2048);
		expect(prefillChunk(4096)).toBe(1024);
		expect(prefillChunk(16_384)).toBe(256);
		expect(prefillChunk(131_072)).toBe(256);
	});
});

describe('gpuAdvice', () => {
	it('explains Firefox on Linux', () => {
		const text = gpuAdvice('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0');
		expect(text).toContain('dom.webgpu.enabled');
		expect(text).toContain('CPU');
	});
	it('points Chrome on Linux at chrome://gpu', () => {
		expect(
			gpuAdvice(
				'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
			),
		).toContain('chrome://gpu');
	});
	it('asks Safari users to update', () => {
		expect(
			gpuAdvice(
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
			),
		).toContain('Safari 26');
	});
});
