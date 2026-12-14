import { describe, expect, it } from 'vitest';
import type { ZipItem } from '~/lib/unzip';
import {
	buildTree,
	downloadNames,
	filesUnder,
	formatDate,
	initiallyOpen,
	looksLikeText,
	previewKind,
	savedLabel,
	search,
	segments,
} from './logic';

function item(name: string, size = 10, compressedSize = size): ZipItem {
	return {
		name,
		directory: name.endsWith('/'),
		symlink: false,
		size: name.endsWith('/') ? 0 : size,
		compressedSize: name.endsWith('/') ? 0 : compressedSize,
		method: 8,
		crc: 0,
		encryption: 'none',
		comment: '',
		offset: 0,
		unsafe: [],
		flags: 0,
		record: new Uint8Array(),
	};
}

describe('buildTree', () => {
	const items = [
		item('project/src/main.ts', 100, 40),
		item('project/'),
		item('project/README.md', 50, 30),
		item('project/src/util10.ts'),
		item('project/src/util2.ts'),
		item('project/docs/'),
		item('top.txt', 5),
	];

	it('nests files under folders, implied or listed, folders first in natural order', () => {
		const root = buildTree(items);
		expect(root.children.map((c) => c.name)).toEqual(['project', 'top.txt']);
		const project = root.children[0]!;
		expect(project.item?.name).toBe('project/');
		expect(project.children.map((c) => c.name)).toEqual(['docs', 'src', 'README.md']);
		expect(project.children[1]!.children.map((c) => c.name)).toEqual(['main.ts', 'util2.ts', 'util10.ts']);
	});

	it('totals files and sizes per folder', () => {
		const root = buildTree(items);
		expect(root).toMatchObject({ files: 5, size: 175, compressedSize: 95 });
		const src = root.children[0]!.children[1]!;
		expect(src).toMatchObject({ path: 'project/src', files: 3, size: 120, compressedSize: 60 });
		expect(root.children[0]!.children[0]).toMatchObject({ name: 'docs', files: 0, size: 0 });
	});

	it('treats backslashes as separators and drops empty segments', () => {
		const root = buildTree([item('win\\path\\file.txt'), item('/abs//x.txt')]);
		expect(root.children.map((c) => c.path)).toEqual(['abs', 'win']);
		expect(filesUnder(root.children[1]!).map((i) => i.name)).toEqual(['win\\path\\file.txt']);
		expect(segments('/a//b/')).toEqual(['a', 'b']);
	});

	it('opens the single top folder chain', () => {
		const root = buildTree([item('a/b/c.txt'), item('a/b/d.txt')]);
		expect([...initiallyOpen(root)]).toEqual(['', 'a', 'a/b']);
		expect([...initiallyOpen(buildTree(items))]).toEqual(['']);
	});
});

describe('downloadNames', () => {
	it('keeps the chosen folder as the top level and cleans unsafe paths', () => {
		const root = buildTree([item('project/src/a.ts'), item('project/src/b/c.ts'), item('../../evil.sh')]);
		const src = root.children.find((c) => c.name === 'project')!.children[0]!;
		expect(downloadNames(src, filesUnder(src))).toEqual(['src/b/c.ts', 'src/a.ts']);
		expect(downloadNames(root, filesUnder(root))).toEqual([
			'evil.sh',
			'project/src/b/c.ts',
			'project/src/a.ts',
		]);
	});
});

describe('search', () => {
	it('matches paths case-insensitively, files only', () => {
		const list = [item('Docs/'), item('docs/Guide.md'), item('src/doc.ts'), item('other.txt')];
		expect(search(list, 'DOC').map((i) => i.name)).toEqual(['docs/Guide.md', 'src/doc.ts']);
		expect(search(list, '  ')).toEqual([]);
	});
});

describe('previews', () => {
	it('picks a preview by extension', () => {
		expect(previewKind('a/b/photo.JPG')).toEqual({ kind: 'image', mime: 'image/jpeg' });
		expect(previewKind('icon.svg')).toEqual({ kind: 'image', mime: 'image/svg+xml' });
		expect(previewKind('src/index.ts')).toEqual({ kind: 'text' });
		expect(previewKind('META-INF/MANIFEST.MF')).toEqual({ kind: 'text' });
		expect(previewKind('LICENSE')).toEqual({ kind: 'text' });
		expect(previewKind('classes.dex')).toEqual({ kind: 'unknown' });
	});

	it('sniffs text', () => {
		const enc = new TextEncoder();
		expect(looksLikeText(enc.encode('plain text ✓'))).toBe(true);
		expect(looksLikeText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBe(false);
		expect(looksLikeText(new Uint8Array([0xff, 0xfe, 0x41]))).toBe(false);
		// A character cut at the 8 KB sample boundary is fine.
		const long = enc.encode(`${'a'.repeat(8191)}é`);
		expect(looksLikeText(long)).toBe(true);
	});
});

describe('labels', () => {
	it('formats dates and savings', () => {
		expect(formatDate(new Date(2024, 2, 5, 6, 7, 8))).toBe('2024-03-05 06:07');
		expect(formatDate(undefined)).toBe('');
		expect(savedLabel(1000, 130)).toBe('−87%');
		expect(savedLabel(10, 10)).toBe('');
		expect(savedLabel(0, 0)).toBe('');
	});
});
