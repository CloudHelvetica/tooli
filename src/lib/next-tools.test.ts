import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { describeFiles, isCatchAll, NEXT_ORDER, nextTools, SHOWN } from './next-tools';
import { tools } from './registry';

const pdf = (name = 'merged.pdf') => ({ name, type: 'application/pdf' });
const png = (name = 'page-1.png') => ({ name, type: 'image/png' });
const slugs = (list: readonly { slug: string }[]) => list.map((tool) => tool.slug);

describe('nextTools', () => {
	const sample = [
		{ slug: 'file-type', accepts: ['*/*'], multiple: true },
		{ slug: 'pdf-rotate', accepts: ['application/pdf', '.pdf'] },
		{ slug: 'pdf-merge', accepts: ['application/pdf', '.pdf'], multiple: true },
		{ slug: 'new-pdf-tool', accepts: ['application/pdf'] },
		{ slug: 'pdf-compress', accepts: ['application/pdf', '.pdf'], multiple: true },
		{ slug: 'image-convert', accepts: ['image/*'], multiple: true },
		{ slug: 'json' },
	];

	it('orders the tools that open the file by usefulness, then the rest as given', () => {
		const { shown, more } = nextTools(sample, [pdf()]);
		expect(slugs(shown)).toEqual(['pdf-compress', 'pdf-merge', 'pdf-rotate', 'new-pdf-tool']);
		expect(more).toEqual([]);
	});

	it('leaves out the tool that made the file and catch-alls', () => {
		const { shown } = nextTools(sample, [pdf()], { exclude: ['pdf-compress'] });
		expect(slugs(shown)).toEqual(['pdf-merge', 'pdf-rotate', 'new-pdf-tool']);
		expect(isCatchAll(sample[0]!)).toBe(true);
		expect(isCatchAll(sample[1]!)).toBe(false);
	});

	it('only offers tools that open several files at once for several files', () => {
		const { shown } = nextTools(sample, [pdf('a.pdf'), pdf('b.pdf')]);
		expect(slugs(shown)).toEqual(['pdf-compress', 'pdf-merge']);
	});

	it('needs every file to be accepted', () => {
		expect(nextTools(sample, [pdf(), png()]).shown).toEqual([]);
		expect(slugs(nextTools(sample, [png()]).shown)).toEqual(['image-convert']);
		// The type is guessed from the name when the browser gives none.
		expect(slugs(nextTools(sample, [{ name: 'scan.PDF', type: '' }]).shown)).toContain('pdf-rotate');
		expect(nextTools(sample, []).shown).toEqual([]);
	});

	it('keeps the rest behind "More"', () => {
		const { shown, more } = nextTools(sample, [pdf()], { limit: 2 });
		expect(slugs(shown)).toEqual(['pdf-compress', 'pdf-merge']);
		expect(slugs(more)).toEqual(['pdf-rotate', 'new-pdf-tool']);
	});

	it('puts the tool that undoes the last step last', () => {
		const imageTools = [
			{ slug: 'images-to-pdf', accepts: ['image/*'], multiple: true },
			{ slug: 'image-convert', accepts: ['image/*'], multiple: true },
			{ slug: 'exif-strip', accepts: ['image/png'], multiple: true },
		];
		expect(slugs(nextTools(imageTools, [png()], { exclude: ['image-convert'] }).shown)).toEqual([
			'images-to-pdf',
			'exif-strip',
		]);
		expect(slugs(nextTools(imageTools, [png()], { exclude: ['pdf-to-images'] }).shown)).toEqual([
			'image-convert',
			'exif-strip',
			'images-to-pdf',
		]);
	});
});

describe('nextTools with the real tools', () => {
	it('suggests finishing touches after merging, at most SHOWN at first', () => {
		const { shown, more } = nextTools(tools, [pdf()], { exclude: ['pdf-merge'] });
		expect(shown).toHaveLength(SHOWN);
		expect(slugs(shown).slice(0, 4)).toEqual([
			'pdf-compress',
			'pdf-page-numbers',
			'pdf-watermark',
			'pdf-split',
		]);
		expect(slugs([...shown, ...more])).not.toContain('pdf-merge');
		expect(slugs([...shown, ...more])).not.toContain('file-type');
		expect(more.length).toBeGreaterThan(0);
	});

	it('suggests making a PDF from converted images', () => {
		const { shown } = nextTools(tools, [png('a.png'), png('b.png')], { exclude: ['image-convert'] });
		expect(slugs(shown)[0]).toBe('images-to-pdf');
		expect(shown.every((tool) => tool.multiple)).toBe(true);
	});

	it('lists only real tools that open files', () => {
		const bySlug = new Map(tools.map((tool) => [tool.slug, tool]));
		for (const slug of NEXT_ORDER) expect(bySlug.get(slug)?.accepts?.length, slug).toBeTruthy();
	});

	it('marks exactly the tools whose drop zone takes several files as multiple', () => {
		const folder = fileURLToPath(new URL('../tools', import.meta.url));
		const withFiles = readdirSync(folder).filter((slug) => tools.find((t) => t.slug === slug)?.accepts);
		for (const slug of withFiles) {
			const page = readFileSync(`${folder}/${slug}/Tool.astro`, 'utf8');
			const drop = /<FileDrop\b[^>]*>/s.exec(page)?.[0] ?? '';
			const tool = tools.find((t) => t.slug === slug)!;
			expect(Boolean(tool.multiple), slug).toBe(/\smultiple[\s/>]/.test(drop));
		}
	});
});

describe('describeFiles', () => {
	it('names one file and counts several', () => {
		expect(describeFiles([pdf('report.pdf')])).toBe('report.pdf');
		expect(describeFiles([pdf('a.pdf'), { name: 'b.PDF', type: '' }])).toBe('the 2 PDFs');
		expect(describeFiles([png(), { name: 'b.jpg', type: 'image/jpeg' }])).toBe('the 2 images');
		expect(describeFiles([pdf(), png()])).toBe('the 2 files');
	});
});
