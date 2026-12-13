import { describe, expect, it } from 'vitest';
import { concatBytes, createZip } from '~/lib/zip';
import { detect, detectType, extensionOf, hexDump, trimPartialUtf8 } from './logic';

const bytes = (...parts: (string | number[])[]) =>
	concatBytes(
		parts.map((p) =>
			typeof p === 'string' ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : Uint8Array.from(p),
		),
	);
const padTo = (b: Uint8Array, n: number) => concatBytes([b, new Uint8Array(Math.max(0, n - b.length))]);
const at = (offset: number, sig: string) => {
	const out = new Uint8Array(offset + sig.length + 16);
	out.set(bytes(sig), offset);
	return out;
};
const text = (s: string) => new TextEncoder().encode(s);
const zip = (...names: string[]) =>
	createZip(names.map((name) => ({ name, data: text(name === 'mimetype' ? '' : 'x') })));
const nameOf = (b: Uint8Array) => detectType(b)?.name;

describe('binary signatures', () => {
	it.each([
		[bytes([0x89], 'PNG\r\n', [0x1a], '\n'), 'PNG image'],
		[bytes([0xff, 0xd8, 0xff, 0xe0]), 'JPEG image'],
		[bytes('GIF89a'), 'GIF image'],
		[bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '), 'WebP image'],
		[bytes('RIFF', [0, 0, 0, 0], 'WAVEfmt '), 'WAV audio'],
		[bytes([0, 0, 0, 0x1c], 'ftypheic', [0, 0, 0, 0], 'mif1heic'), 'HEIC image'],
		[bytes([0, 0, 0, 0x1c], 'ftypavif', [0, 0, 0, 0], 'avifmif1'), 'AVIF image'],
		[bytes([0, 0, 0, 0x18], 'ftypisom', [0, 0, 2, 0], 'isomiso2'), 'MPEG-4 video'],
		[bytes([0, 0, 0, 0x14], 'ftypqt  ', [0, 0, 0, 0], 'qt  '), 'QuickTime video'],
		[bytes([0, 0, 0, 0x14], 'ftypM4A ', [0, 0, 0, 0], 'M4A '), 'MPEG-4 audio (M4A)'],
		[bytes('II*', [0], [8, 0, 0, 0]), 'TIFF image (or camera RAW)'],
		[bytes('II*', [0], [0x10, 0, 0, 0], 'CR'), 'Canon RAW (CR2)'],
		[padTo(bytes('BM', [0, 0, 0, 0], [0, 0, 0, 0], [54, 0, 0, 0], [40, 0, 0, 0]), 30), 'BMP image'],
		[bytes([0, 0, 1, 0, 1, 0]), 'Windows icon'],
		[bytes('8BPS'), 'Photoshop document'],
		[bytes('%PDF-1.7\n'), 'PDF document'],
		[bytes('\n\n  %PDF-1.4'), 'PDF document'],
		[
			bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
			'Microsoft Office 97–2003 file or installer (OLE)',
		],
		[bytes('{\\rtf1\\ansi'), 'Rich Text document'],
		[bytes([0x1f, 0x8b, 8]), 'Gzip archive'],
		[bytes('BZh9'), 'Bzip2 archive'],
		[bytes([0xfd], '7zXZ', [0]), 'XZ archive'],
		[bytes('7z', [0xbc, 0xaf, 0x27, 0x1c]), '7-Zip archive'],
		[bytes('Rar!', [0x1a, 7, 1, 0]), 'RAR archive'],
		[bytes([0x28, 0xb5, 0x2f, 0xfd]), 'Zstandard archive'],
		[at(257, 'ustar'), 'TAR archive'],
		[at(0x8001, 'CD001'), 'Disk image (ISO 9660)'],
		[bytes('!<arch>\ndebian-binary'), 'Debian package'],
		[
			bytes([0x7f], 'ELF', [2, 1, 1, 0], [0, 0, 0, 0, 0, 0, 0, 0], [3, 0]),
			'Linux/Unix program or shared library (ELF)',
		],
		[bytes([0xcf, 0xfa, 0xed, 0xfe]), 'macOS program (Mach-O)'],
		[bytes([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]), 'macOS universal program (Mach-O)'],
		[bytes([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]), 'Java class file'],
		[bytes([0], 'asm', [1, 0, 0, 0]), 'WebAssembly module'],
		[bytes('L', [0, 0, 0, 1, 0x14, 2, 0]), 'Windows shortcut'],
		[bytes('fLaC'), 'FLAC audio'],
		[at(28, 'OpusHead').map((v, i) => (i < 4 ? 'OggS'.charCodeAt(i) : v)), 'Opus audio'],
		[bytes('ID3', [4, 0]), 'MP3 audio'],
		[bytes([0xff, 0xfb, 0x90, 0x64]), 'MP3 audio'],
		[bytes([0xff, 0xf1, 0x50, 0x80]), 'AAC audio (ADTS)'],
		[bytes('MThd'), 'MIDI audio'],
		[bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], 'webm'), 'WebM video'],
		[bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88], 'matroska'), 'Matroska video'],
		[bytes('wOF2'), 'WOFF2 font'],
		[bytes('OTTO'), 'OpenType font'],
		[bytes([0, 1, 0, 0, 0, 0x10, 0, 0x80, 0, 4, 0, 0]), 'TrueType font'],
		[bytes('SQLite format 3', [0]), 'SQLite database'],
		[bytes('PAR1'), 'Parquet data'],
		[at(128, 'DICM'), 'DICOM medical image'],
		[bytes([0x03, 0xd9, 0xa2, 0x9a]), 'KeePass database'],
	])('%#: %s', (input, expected) => {
		expect(nameOf(input)).toBe(expected);
	});

	it('tells EXEs from DLLs using the PE header', () => {
		const pe = (characteristics: number) => {
			const b = new Uint8Array(0x100);
			b.set(bytes('MZ'));
			b[0x3c] = 0x80;
			b.set(bytes('PE\0\0'), 0x80);
			b[0x80 + 22] = characteristics & 0xff;
			b[0x80 + 23] = characteristics >> 8;
			return b;
		};
		expect(nameOf(pe(0x0102))).toBe('Windows program (EXE)');
		expect(nameOf(pe(0x2102))).toBe('Windows library (DLL)');
		expect(nameOf(bytes('MZ', [0x90, 0]))).toBe('DOS program');
	});
});

describe('ZIP-based formats', () => {
	it('recognises Office, OpenDocument, EPUB, Android and Java packages', () => {
		expect(nameOf(zip('[Content_Types].xml', '_rels/.rels', 'word/document.xml'))).toBe('Word document');
		expect(nameOf(zip('[Content_Types].xml', 'xl/workbook.xml'))).toBe('Excel spreadsheet');
		expect(nameOf(zip('[Content_Types].xml', 'ppt/presentation.xml'))).toBe('PowerPoint presentation');
		expect(nameOf(zip('AndroidManifest.xml', 'classes.dex'))).toBe('Android app (APK)');
		expect(nameOf(zip('META-INF/MANIFEST.MF', 'com/example/App.class'))).toBe('Java archive (JAR)');
		const epub = createZip([
			{ name: 'mimetype', data: text('application/epub+zip') },
			{ name: 'META-INF/container.xml', data: text('<x/>') },
		]);
		expect(nameOf(epub)).toBe('EPUB e-book');
		const odt = createZip([
			{ name: 'mimetype', data: text('application/vnd.oasis.opendocument.spreadsheet') },
		]);
		expect(nameOf(odt)).toBe('OpenDocument spreadsheet');
	});

	it('flags macros in Office files', () => {
		const type = detectType(zip('[Content_Types].xml', 'xl/workbook.xml', 'xl/vbaProject.bin'))!;
		expect(type.notes).toEqual(['Contains VBA macros']);
		expect(type.extensions[0]).toBe('xlsm');
	});

	it('falls back to a plain ZIP and lists a few entries', () => {
		const type = detectType(zip('a.txt', 'b.txt'))!;
		expect(type.name).toBe('ZIP archive');
		expect(type.notes).toEqual(['2 entries seen, e.g. a.txt, b.txt']);
	});
});

describe('text formats', () => {
	it.each([
		['#!/usr/bin/env bash\necho hi', 'Shell script'],
		['#!/usr/bin/python3\nprint(1)', 'Python script'],
		['#!/usr/bin/env node\n', 'JavaScript script'],
		['-----BEGIN CERTIFICATE-----\nMIIB', 'Certificate (PEM)'],
		['-----BEGIN OPENSSH PRIVATE KEY-----\n', 'Private key (OPENSSH PRIVATE KEY)'],
		['ssh-ed25519 AAAAC3Nza me@host', 'SSH key'],
		['<!DOCTYPE html><html></html>', 'HTML document'],
		['<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>', 'SVG image'],
		['<?xml version="1.0"?><!-- c --><svg>', 'SVG image'],
		['<?xml version="1.0"?><plist/>', 'XML document'],
		['{"a": [1, 2]}', 'JSON data'],
		['From: a@b.c\nSubject: hi', 'Email message'],
		['BEGIN:VCARD\nVERSION:4.0', 'Contact card (vCard)'],
		['WEBVTT\n\n00:01.000 --> 00:02.000', 'WebVTT subtitles'],
		['hello, world\nnaïve café ☕', 'Plain text'],
	])('%s', (input, expected) => {
		expect(nameOf(text(input))).toBe(expected);
	});

	it('recognises UTF-16 by its byte-order mark', () => {
		expect(nameOf(bytes([0xff, 0xfe], 'h', [0], 'i', [0]))).toBe('Text (UTF-16)');
	});

	it('does not call binary data text', () => {
		expect(detectType(bytes([1, 2, 3, 0, 5, 6, 7, 8, 9]))).toBeNull();
		expect(detectType(bytes([0xc3, 0x28, 0x41]))).toBeNull(); // invalid UTF-8
	});

	it('copes with a sample that cuts a character in half', () => {
		const euro = text('€'); // 3 bytes
		expect([...trimPartialUtf8(concatBytes([text('ab'), euro.subarray(0, 2)]))]).toEqual([0x61, 0x62]);
		expect(trimPartialUtf8(concatBytes([text('ab'), euro]))).toHaveLength(5);
		const big = concatBytes([text('x'.repeat(8190)), euro]);
		expect(nameOf(big)).toBe('Plain text');
	});
});

describe('detect', () => {
	const png = bytes([0x89], 'PNG\r\n', [0x1a], '\n');
	const exe = (() => {
		const b = new Uint8Array(0x100);
		b.set(bytes('MZ'));
		b[0x3c] = 0x80;
		b.set(bytes('PE\0\0'), 0x80);
		return b;
	})();

	it('confirms matching extensions, case-insensitively', () => {
		expect(detect(png, 'Screenshot.PNG')).toMatchObject({ extension: 'png', extensionMatches: true });
		expect(detect(text('a,b\n1,2'), 'data.csv').extensionMatches).toBe(true);
	});

	it('explains a harmless mismatch', () => {
		const result = detect(png, 'photo.jpg');
		expect(result.extensionMatches).toBe(false);
		expect(result.warning).toEqual({
			level: 'info',
			message: 'Named “.jpg” but the content is a PNG image (usually .png).',
		});
		expect(detect(text('plain'), 'report.pdf').warning!.level).toBe('info');
	});

	it('warns loudly about disguised programs', () => {
		const result = detect(exe, 'invoice.pdf');
		expect(result.warning!.level).toBe('danger');
		expect(result.warning!.message).toMatch(/Windows program \(EXE\)/);
		expect(detect(exe, 'setup.exe').warning).toBeUndefined();
		// A script saved as .txt can't run by double-clicking, so it's only a note.
		expect(detect(text('#!/bin/sh\nrm -rf /'), 'notes.txt').warning!.level).toBe('info');
	});

	it('handles names without an extension and empty files', () => {
		expect(detect(png, 'image')).toMatchObject({ extension: '', extensionMatches: null });
		expect(detect(text('#!/bin/sh'), 'run').extensionMatches).toBe(true);
		expect(detect(new Uint8Array(), 'empty.txt').type!.name).toBe('Empty file');
		expect(detect(bytes([1, 0, 2]), 'x.bin')).toEqual({
			type: null,
			extension: 'bin',
			extensionMatches: null,
		});
	});

	it('reads extensions from names and paths', () => {
		expect(extensionOf('a.tar.GZ')).toBe('gz');
		expect(extensionOf('.bashrc')).toBe('');
		expect(extensionOf('dir.d/file')).toBe('');
	});
});

describe('hexDump', () => {
	it('prints offset, hex and ASCII columns', () => {
		const dump = hexDump(bytes([0x89], 'PNG\r\n', [0x1a], '\n', [0, 0, 0, 0x0d], 'IHDR', [0, 0, 1]), 64);
		expect(dump.split('\n')).toEqual([
			'00000000  89 50 4e 47 0d 0a 1a 0a  00 00 00 0d 49 48 44 52  |.PNG........IHDR|',
			'00000010  00 00 01                                          |...|',
		]);
	});

	it('limits the length', () => {
		expect(hexDump(new Uint8Array(100), 32).split('\n')).toHaveLength(2);
		expect(hexDump(new Uint8Array())).toBe('');
	});
});
