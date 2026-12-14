import {
	concatTransformationMatrix,
	decodePDFRawStream,
	degrees,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFRawStream,
	StandardFonts,
	type PDFObject,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildTiff, jpegApp1Exif, jpegSegment, pngChunk, PNG_SIGNATURE } from '~/lib/testing/images';
import { rawTextPages, viewPages } from '~/lib/testing/pdfjs';
import { concatBytes } from '~/lib/zip';
import {
	confidenceLevel,
	describeDropped,
	describePlan,
	drawableText,
	imageDensity,
	imagesPdf,
	pageDpi,
	placeWords,
	planPages,
	readLines,
	readScale,
	searchablePdf,
	textAmount,
	tidyText,
	toPgm,
	wordStats,
	type Box,
	type OcrLine,
	type OcrPage,
	type TesseractBlock,
} from './logic';

const box = (x0: number, y0: number, x1: number, y1: number): Box => ({ x0, y0, x1, y1 });

/**
 * What Tesseract (tesseract.js 7, English) read from two lines of a 300 dpi scan turned 3°
 * anticlockwise: 2008 × 304 pixels.
 */
const TURNED: TesseractBlock[] = [
	{
		paragraphs: [
			{
				lines: [
					{
						bbox: box(54, 64, 1834, 192),
						baseline: box(54, 189, 1834, 95),
						rowAttributes: { rowHeight: 47 },
						words: (
							[
								['The', 54, 150, 137, 188],
								['quick', 156, 142, 270, 192],
								['brown', 285, 140, 418, 176],
								['fox', 433, 132, 500, 168],
								['jumps', 514, 128, 645, 174],
								['over', 663, 125, 757, 156],
								['the', 772, 113, 839, 151],
								['lazy', 858, 110, 943, 153],
								['dog.', 959, 104, 1051, 148],
								['Pack', 1072, 94, 1180, 135],
								['my', 1197, 99, 1259, 137],
								['box', 1276, 88, 1355, 124],
								['with', 1368, 80, 1455, 119],
								['five', 1472, 77, 1547, 114],
								['dozen', 1565, 72, 1697, 109],
								['liquor', 1715, 64, 1834, 109],
							] as const
						).map(([text, x0, y0, x1, y1]) => ({
							text,
							confidence: text === 'Pack' ? 52 : 96,
							bbox: box(x0, y0, x1, y1),
						})),
					},
				],
			},
		],
	},
	{
		paragraphs: [
			{
				lines: [
					{
						bbox: box(57, 224, 158, 270),
						baseline: box(57, 261, 158, 255),
						rowAttributes: { rowHeight: 47 },
						words: [{ text: 'jugs.', confidence: 96, bbox: box(57, 224, 158, 270) }],
					},
				],
			},
		],
	},
];
const TURNED_SIZE = { width: 2008, height: 304 };
const DPI300 = 300 / 72;

const turnedPage = (): OcrPage => ({
	scale: DPI300,
	lines: readLines(TURNED),
	text: 'The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor\n\njugs.',
	confidence: 95,
});

/** tesseract.js's check for an EXIF orientation tag in the first 500 bytes of an image. */
const exifTag = (image: Uint8Array) => /1 18 0 3 0 0 0 1 0 (\d)/.exec([...image.slice(0, 500)].join(' '));

describe('toPgm', () => {
	it('makes a grey PGM, flattening transparency onto white', () => {
		const rgba = [
			255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 128, 10, 20, 30, 255,
		];
		const pgm = toPgm(rgba, 3, 2);
		const header = new TextDecoder().decode(pgm.subarray(0, pgm.length - 6));
		expect(header).toMatch(/^P5\n#[ ]+\n3 2\n255\n$/);
		expect([...pgm.subarray(pgm.length - 6)]).toEqual([255, 0, 76, 255, 127, 18]);
	});

	it('keeps pixels out of the bytes tesseract.js searches for an EXIF orientation', () => {
		// Grey levels that spell out an orientation tag ("rotate 180°") at the very start.
		const levels = [1, 18, 0, 3, 0, 0, 0, 1, 0, 3, ...Array(90).fill(255)];
		const rgba = levels.flatMap((v) => [v, v, v, 255]);
		const pgm = toPgm(rgba, 10, 10);
		expect(exifTag(new Uint8Array(levels))).not.toBeNull();
		expect(exifTag(pgm)).toBeNull();
		expect(pgm.indexOf(18)).toBeGreaterThanOrEqual(500);
	});

	it('rejects an empty image', () => {
		expect(() => toPgm([], 0, 0)).toThrow(/No pixels/);
	});
});

describe('reading results', () => {
	it('reads lines and words in order, with their baselines and heights', () => {
		const lines = readLines(TURNED);
		expect(lines.map((l) => l.words.map((w) => w.text).join(' '))).toEqual([
			'The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor',
			'jugs.',
		]);
		expect(lines[0]!.baseline).toEqual(box(54, 189, 1834, 95));
		expect(lines[0]!.height).toBe(47);
		expect(wordStats(turnedPage())).toEqual({ words: 17, doubtful: 1 });
	});

	it('drops empty words and lines and copes with a missing baseline or row height', () => {
		const lines = readLines([
			{
				paragraphs: [
					{
						lines: [
							{
								bbox: box(10, 20, 110, 50),
								baseline: box(10, 45, 10, 45),
								words: [
									{ text: ' ', confidence: 0, bbox: box(10, 20, 20, 50) },
									{ text: ' Hi ', confidence: 90, bbox: box(30, 20, 110, 50) },
								],
							},
							{ bbox: box(0, 60, 10, 70), baseline: box(0, 70, 10, 70), words: [] },
						],
					},
				],
			},
		]);
		expect(lines).toEqual<OcrLine[]>([
			{
				words: [{ text: 'Hi', confidence: 90, box: box(30, 20, 110, 50) }],
				baseline: box(10, 50, 110, 50),
				height: 30,
			},
		]);
		expect(readLines(null)).toEqual([]);
	});

	it('tidies the text and rates the confidence', () => {
		expect(tidyText('Title  \n\n\n\nBody text\t\nmore\n\n')).toBe('Title\n\nBody text\nmore');
		expect([95, 85, 70, 59].map(confidenceLevel)).toEqual(['good', 'good', 'fair', 'poor']);
	});
});

describe('placeWords', () => {
	it("puts each word level over the word Tesseract saw, on its line's baseline", () => {
		const page = turnedPage();
		const viewHeight = TURNED_SIZE.height / DPI300;
		const placed = placeWords(page, viewHeight);
		expect(placed).toHaveLength(17);
		const words = page.lines.flatMap((l) => l.words);
		for (const [i, word] of placed.entries()) {
			const line = page.lines[i < 16 ? 0 : 1]!;
			const b = words[i]!.box;
			expect(word.text).toBe(words[i]!.text);
			expect(word.last).toBe(i === 15 || i === 16);
			expect(word.height).toBeCloseTo(47 / DPI300, 6);
			expect(word.x).toBeCloseTo(b.x0 / DPI300, 6);
			expect(word.width).toBeCloseTo((b.x1 - b.x0) / DPI300, 6);
			// The baseline crosses the middle of the word at the height the word is given.
			const { x0, y0, x1, y1 } = line.baseline;
			const middle = (b.x0 + b.x1) / 2;
			expect((viewHeight - word.y) * DPI300).toBeCloseTo(y0 + ((middle - x0) * (y1 - y0)) / (x1 - x0), 6);
			// The middle of Tesseract's box is inside the box the word is given.
			const up = viewHeight - (b.y0 + b.y1) / 2 / DPI300 - word.y;
			expect(up).toBeGreaterThan(-0.25 * word.height);
			expect(up).toBeLessThan(0.75 * word.height);
		}
		// Along the line, rising 3°, each word sits higher than the one before.
		for (let i = 1; i < 16; i++) expect(placed[i]!.y).toBeGreaterThan(placed[i - 1]!.y);
	});

	it('keeps a word within its box when the baseline is off', () => {
		const lines: OcrLine[] = [
			{
				baseline: box(0, 0, 10, 1000),
				height: 40,
				words: [{ text: 'steep', confidence: 90, box: box(100, 300, 200, 340) }],
			},
		];
		const [word] = placeWords({ scale: 1, lines, text: '', confidence: 90 }, 1000);
		expect(word!.y).toBe(1000 - 340);
	});
});

describe('drawableText', () => {
	const font = PDFDocument.create().then((doc) => doc.embedFont(StandardFonts.Helvetica));
	it('keeps what the standard fonts can show and maps or drops the rest', async () => {
		const supported = new Set((await font).getCharacterSet());
		expect(drawableText('Café “naïve” €5 – ½', supported)).toEqual({
			text: 'Café “naïve” €5 – ½',
			dropped: [],
		});
		expect(drawableText('ﬁnal −5 x′ ①', supported)).toEqual({ text: "final -5 x' 1", dropped: [] });
		expect(drawableText('Łódź', supported)).toEqual({ text: 'ódz', dropped: ['Ł'] });
		expect(drawableText('漢字 漢', supported)).toEqual({ text: ' ', dropped: ['漢', '字'] });
	});

	it('explains what was left out', () => {
		expect(describeDropped([])).toBe('');
		expect(describeDropped(['Ł'])).toMatch(/one character was left out of its text layer \(Ł\)/);
		expect(describeDropped([...'αβγδεζηθι'])).toMatch(/9 characters were left out .*\(α β γ δ ε ζ η θ …\)/);
	});
});

// ----- The searchable PDF, read back with PDF.js -----

const VIEW = { width: 600, height: 800 };
/** Render scale of the made-up scans below: 144 dpi. */
const SCALE = 2;

/** Words Tesseract might report on a 600 × 800 point page rendered at 144 dpi (1200 × 1600 px). */
const SCAN_LINES: OcrLine[] = [
	{
		baseline: box(100, 200, 1100, 200),
		height: 40,
		words: [
			{ text: 'Invoice', confidence: 95, box: box(100, 165, 260, 208) },
			{ text: '48213', confidence: 95, box: box(280, 168, 400, 200) },
		],
	},
	{
		// Rising to the right by atan(35 / 1000) ≈ 2.0°.
		baseline: box(100, 400, 1100, 365),
		height: 40,
		words: [
			{ text: 'Total', confidence: 90, box: box(100, 360, 200, 401) },
			{ text: '€1,284.50', confidence: 88, box: box(230, 350, 420, 400) },
			{ text: 'ﬁnal', confidence: 80, box: box(450, 345, 520, 390) },
			{ text: 'Łódź', confidence: 70, box: box(560, 340, 660, 390) },
		],
	},
	// One word per line, far apart, so PDF.js reports each as its own item.
	...[
		['North', 200, 700, 30],
		['West', 150, 1000, 60],
		['corner', 900, 1300, 24],
	].map(([text, x, y, height]) => ({
		baseline: box(x as number, y as number, (x as number) + 300, y as number),
		height: height as number,
		words: [
			{
				text: text as string,
				confidence: 99,
				box: box(x as number, (y as number) - (height as number), (x as number) + 180, (y as number) + 5),
			},
		],
	})),
];

const scanPage = (lines = SCAN_LINES): OcrPage => ({ scale: SCALE, lines, text: '', confidence: 90 });

/**
 * One page per rotation, each 600 × 800 as displayed, inside a larger media box with a
 * crop box; their content leaves the transformation matrix changed, as some producers' does.
 */
async function rotatedPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (const rotation of [0, 90, 180, 270]) {
		const [w, h] = rotation % 180 ? [800, 600] : [600, 800];
		const page = doc.addPage([w + 120, h + 90]);
		page.setCropBox(70, 40, w, h);
		page.setRotation(degrees(rotation));
		page.drawText('Printed', { x: 300, y: 300, size: 10, font });
		page.pushOperators(concatTransformationMatrix(3, 0, 0, 3, 50, 50));
	}
	doc.addPage([600, 800]);
	return doc.save();
}

async function contentOf(bytes: Uint8Array, index: number): Promise<string> {
	const doc = await PDFDocument.load(bytes);
	const contents = doc.getPage(index).node.Contents() as PDFObject;
	const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
	return refs
		.map((ref) => doc.context.lookup(ref))
		.map((stream) => new TextDecoder().decode(decodePDFRawStream(stream as PDFRawStream).decode()))
		.join('\n');
}

/** Where a test word should appear, worked out from its pixels (y down) on the 144 dpi render. */
function expected(line: OcrLine, word: OcrLine['words'][number]) {
	const { x0, y0, x1, y1 } = line.baseline;
	const middle = (word.box.x0 + word.box.x1) / 2;
	const baseY = y0 + ((middle - x0) * (y1 - y0)) / (x1 - x0);
	return { x: word.box.x0 / SCALE, y: VIEW.height - baseY / SCALE };
}

describe('searchablePdf', () => {
	it('lays the words where they are on the page as displayed, at every rotation and crop', async () => {
		const original = await rotatedPdf();
		const results = [0, 1, 2, 3].map((index) => ({ index, page: scanPage() }));
		const { bytes, dropped } = await searchablePdf(original, results);
		expect(dropped).toEqual(['Ł']);
		const view = await viewPages(bytes);
		expect(view).toHaveLength(5);
		for (const page of view.slice(0, 4)) {
			expect({ width: page.width, height: page.height }).toEqual(VIEW);
			// The page's own text is still there, then the text layer.
			expect(page.text.replace(/\s+/g, ' ').trim()).toBe(
				'Printed Invoice 48213 Total €1,284.50 final ódz North West corner',
			);
			// Each item starts at a word's start, on its baseline, upright as the page is shown.
			const items = page.items.filter((item) => item.str !== 'Printed');
			expect(items.length).toBeGreaterThanOrEqual(5);
			const words = SCAN_LINES.flatMap((line) => line.words.map((word) => ({ line, word })));
			const find = (text: string) =>
				words.find(({ word }) => word.text === text.replace('ódz', 'Łódź').replace('final', 'ﬁnal'))!;
			for (const item of items) {
				const texts = item.str.trim().split(' ');
				const first = find(texts[0]!);
				const last = find(texts.at(-1)!);
				const want = expected(first.line, first.word);
				expect(item.x).toBeCloseTo(want.x, 1);
				expect(item.y).toBeCloseTo(want.y, 1);
				expect(item.angle).toBe(0);
				// It runs from the start of its first word to the end of its last.
				expect(item.width).toBeCloseTo((last.word.box.x1 - first.word.box.x0) / SCALE, 1);
			}
			// The one-word lines are each exactly where and as long as the word in the image.
			for (const text of ['North', 'West', 'corner']) {
				const item = page.items.find((i) => i.str.trim() === text)!;
				const line = SCAN_LINES.find((l) => l.words[0]!.text === text)!;
				expect(item).toMatchObject({ angle: 0 });
				expect(item.x).toBeCloseTo(line.words[0]!.box.x0 / SCALE, 2);
				expect(item.y).toBeCloseTo(VIEW.height - line.baseline.y0 / SCALE, 2);
				expect(item.width).toBeCloseTo(90, 2);
			}
		}
		// A page that wasn't read gets no text.
		expect(view[4]!.items).toEqual([]);
	});

	it('sizes the text to its line and keeps it invisible', async () => {
		const { bytes } = await searchablePdf(await rotatedPdf(), [{ index: 1, page: scanPage() }]);
		const [, raw] = await rawTextPages(bytes);
		const helveticaHeight = (718 + 207) / 1000;
		for (const text of ['North', 'West', 'corner']) {
			const item = raw!.items.find((i) => i.str.trim() === text)!;
			const line = SCAN_LINES.find((l) => l.words[0]!.text === text)!;
			const size = Math.hypot(item.transform[2]!, item.transform[3]!);
			expect(size * helveticaHeight).toBeCloseTo(line.height / SCALE, 1);
		}
		const content = await contentOf(bytes, 1);
		// The original content, isolated in q … Q so its matrix change doesn't reach the layer.
		expect(content).toMatch(/^q\b/);
		expect(content).toMatch(/3 0 0 3 50 50 cm\s+Q\s+q\s+BT\s+3 Tr\b/);
		expect(content.slice(content.indexOf('3 Tr')).match(/\bTj\b/g)).toHaveLength(9);
		expect(content.trimEnd()).toMatch(/ET\s+Q$/);
		// Untouched pages keep their content as it was.
		expect(await contentOf(bytes, 0)).not.toMatch(/\bTr\b/);
		// The font lists its glyph widths, so every viewer measures the words the same way.
		const doc = await PDFDocument.load(bytes);
		const fonts = doc.getPage(1).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
		const key = /\/(\S+) [\d.]+ Tf/.exec(content.slice(content.indexOf('3 Tr')))![1]!;
		const helvetica = fonts.lookup(PDFName.of(key), PDFDict);
		expect(String(helvetica.get(PDFName.of('BaseFont')))).toBe('/Helvetica');
		const widths = helvetica.lookup(PDFName.of('Widths'), PDFArray).asArray().map(Number);
		expect(widths).toHaveLength(224);
		expect(String(helvetica.get(PDFName.of('FirstChar')))).toBe('32');
		expect([widths[0], widths['W'.charCodeAt(0) - 32], widths[0x80 - 32], widths[0xe9 - 32]]).toEqual([
			278, 944, 556, 556,
		]);
	});

	it('reads back as the text Tesseract found, on a page sized to the scan', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([TURNED_SIZE.width / DPI300, TURNED_SIZE.height / DPI300]);
		const { bytes } = await searchablePdf(await doc.save(), [{ index: 0, page: turnedPage() }]);
		const [page] = await viewPages(bytes);
		expect(page!.text.replace(/\s+/g, ' ').trim()).toBe(
			'The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs.',
		);
		const placed = placeWords(turnedPage(), TURNED_SIZE.height / DPI300);
		// Each item starts where its first word does.
		for (const item of page!.items) {
			const word = placed.find((w) => w.text === item.str.trim().split(' ')[0])!;
			expect(item.x).toBeCloseTo(word.x, 1);
			expect(item.y).toBeCloseTo(word.y, 1);
			expect(item.angle).toBe(0);
		}
	});

	it('rejects a file that is not a PDF', async () => {
		await expect(searchablePdf(new Uint8Array([1, 2, 3]), [])).rejects.toThrow(/valid PDF/);
	});
});

// ----- Images -----

/** A JPEG pdf-lib can embed (it only reads the frame header), with JFIF density and EXIF. */
function jpeg(width: number, height: number, orientation: number, dpi = 0): Uint8Array {
	const tiff = buildTiff({
		image: [
			{ tag: 0x010f, type: 'ascii', value: 'SecretCam' },
			{ tag: 0x0112, type: 'short', value: [orientation] },
		],
	});
	const jfif = new Uint8Array([
		0x4a,
		0x46,
		0x49,
		0x46,
		0,
		1,
		1,
		dpi ? 1 : 0,
		dpi >> 8,
		dpi & 255,
		dpi >> 8,
		dpi & 255,
		0,
		0,
	]);
	return concatBytes([
		new Uint8Array([0xff, 0xd8]),
		jpegSegment(0xe0, jfif),
		jpegApp1Exif(tiff),
		jpegSegment(0xdb, new Uint8Array(65)),
		jpegSegment(0xc0, new Uint8Array([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0])),
		jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
		new Uint8Array([0x12, 0x34, 0xff, 0xd9]),
	]);
}

/** A PNG header with a pHYs chunk (pixels per metre); not decodable. */
function pngWithDensity(perMetre: number, unit = 1): Uint8Array {
	const phys = new Uint8Array(9);
	const view = new DataView(phys.buffer);
	view.setUint32(0, perMetre);
	view.setUint32(4, perMetre);
	phys[8] = unit;
	return concatBytes([
		PNG_SIGNATURE,
		pngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
		pngChunk('pHYs', phys),
		pngChunk('IDAT', new Uint8Array([1, 2, 3])),
		pngChunk('IEND', new Uint8Array()),
	]);
}

describe('page size for images', () => {
	it('reads the density JPEG and PNG files declare', () => {
		expect(imageDensity(jpeg(10, 10, 1, 300))).toBe(300);
		expect(imageDensity(jpeg(10, 10, 1, 0))).toBeUndefined();
		expect(imageDensity(pngWithDensity(11811))).toBeCloseTo(300, 0);
		expect(imageDensity(pngWithDensity(11811, 0))).toBeUndefined();
		expect(imageDensity(new Uint8Array([1, 2, 3]))).toBeUndefined();
	});

	it('trusts a density that gives a paper-sized page, and fits anything else on A4', () => {
		expect(pageDpi(2480, 3508, 300)).toBe(300);
		expect(pageDpi(1700, 2200, 200)).toBe(200);
		// A phone photo "at 72 dpi" would be a 56-inch page.
		expect(pageDpi(4032, 3024, 72)).toBeCloseTo(4032 / (841.89 / 72), 6);
		expect(pageDpi(3300, 2550)).toBeCloseTo(282.2, 1);
		// Small images are not blown up.
		expect(pageDpi(800, 600)).toBe(72);
	});

	it('reads screenshots and small photos enlarged, and scans as they are', () => {
		expect(readScale(1920, 1080)).toBe(2);
		expect(readScale(2000, 1500)).toBe(2);
		expect(readScale(2480, 3508)).toBe(1);
		expect(readScale(4032, 3024)).toBe(1);
	});
});

describe('imagesPdf', () => {
	it('makes a page per image, the right way up, with its words where they are', async () => {
		// Stored 1600 × 1200 and turned a quarter (EXIF 6): shown 1200 × 1600, at 200 dpi.
		const photo = jpeg(1600, 1200, 6, 200);
		const ocr: OcrPage = { scale: 200 / 72, lines: SCAN_LINES.slice(0, 1), text: '', confidence: 90 };
		const { bytes, dropped } = await imagesPdf([
			{ bytes: photo, dpi: 200, page: ocr },
			{ bytes: jpeg(300, 200, 1), dpi: 72 },
		]);
		expect(dropped).toEqual([]);
		const doc = await PDFDocument.load(bytes);
		expect(doc.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([
			[432, 576],
			[300, 200],
		]);
		expect(await contentOf(bytes, 0)).toMatch(/0 -576 432 0 0 576 cm/);
		const view = await viewPages(bytes);
		expect(view[0]!.text.trim()).toBe('Invoice 48213');
		const item = view[0]!.items[0]!;
		expect(item.x).toBeCloseTo((100 * 72) / 200, 2);
		expect(item.y).toBeCloseTo(576 - (200 * 72) / 200, 2);
		expect(view[1]!.items).toEqual([]);
		// The camera's EXIF data stays out of the PDF.
		expect(new TextDecoder('latin1').decode(bytes)).not.toContain('SecretCam');
	});

	it('names the image that could not be added', async () => {
		await expect(
			imagesPdf([{ bytes: new Uint8Array([1, 2, 3]), dpi: 72, name: 'scan.webp' }]),
		).rejects.toThrow(/“scan.webp” couldn't be added to the PDF: only JPEG and PNG/);
		await expect(imagesPdf([])).rejects.toThrow(/at least one/);
	});
});

describe('choosing pages', () => {
	it('counts letters and digits only', () => {
		expect(textAmount('Page 3 — ok!')).toBe(7);
		expect(textAmount('  \n ')).toBe(0);
	});

	it('skips pages that already have text when asked', () => {
		const amounts = [0, 500, 3, 25];
		expect(planPages([0, 1, 2, 3], amounts, true)).toEqual({ read: [0, 2], skip: [1, 3] });
		expect(planPages([0, 1, 2, 3], amounts, false)).toEqual({ read: [0, 1, 2, 3], skip: [] });
		expect(planPages([1], amounts, true)).toEqual({ read: [], skip: [1] });
	});

	it('describes the plan', () => {
		expect(describePlan({ read: [0, 1, 2, 3], skip: [] }, 4)).toBe('Reads all 4 pages.');
		expect(describePlan({ read: [0, 2], skip: [1, 3] }, 4)).toBe(
			'Reads 2 pages. Skips pages 2, 4, which already have text.',
		);
		expect(describePlan({ read: [], skip: [1] }, 4)).toBe(
			'Nothing to read. Skips page 2, which already has text.',
		);
	});
});
