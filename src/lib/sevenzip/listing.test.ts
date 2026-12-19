import { describe, expect, it } from 'vitest';
import { createSwitches, explainFailure, isNestedArchive, parseListing, safeEntryPath } from './listing';

const SEVEN_Z = `
7-Zip (z) 24.09 (LE) : Copyright (c) 1999-2024 Igor Pavlov : 2024-11-29

Scanning the drive for archives:
1 file, 206 bytes (1 KiB)

Listing archive: /in/x.7z

--
Path = /in/x.7z
Type = 7z
Physical Size = 206
Headers Size = 190
Method = LZMA2:12 7zAES
Solid = -
Blocks = 1

----------
Path = docs
Size = 0
Packed Size = 0
Modified = 2026-12-19 12:00:00.0000000
Attributes = D drwxr-xr-x
CRC =
Encrypted = -

Path = docs/a.txt
Size = 5
Packed Size = 16
Modified = 2026-12-19 12:28:05.5940000
Attributes = A -rw-rw-rw-
CRC = 3610A686
Encrypted = +
Method = LZMA2:12 7zAES:19
Block = 0
`;

describe('parseListing', () => {
	it('reads the archive type, its properties and entries', () => {
		const listing = parseListing(SEVEN_Z);
		expect(listing.type).toBe('7z');
		expect(listing.properties.Method).toBe('LZMA2:12 7zAES');
		expect(listing.properties.Path).toBeUndefined();
		expect(listing.entries).toEqual([
			{
				path: 'docs',
				folder: true,
				size: 0,
				packed: 0,
				modified: '2026-12-19 12:00:00.0000000',
				encrypted: false,
				link: undefined,
			},
			{
				path: 'docs/a.txt',
				folder: false,
				size: 5,
				packed: 16,
				modified: '2026-12-19 12:28:05.5940000',
				encrypted: true,
				link: undefined,
			},
		]);
	});

	it('takes the innermost layer of a disk image', () => {
		const listing = parseListing(
			[
				'--',
				'Path = disk.vhd',
				'Type = VHD',
				'',
				'--',
				'Path = disk.vhd',
				'Type = NTFS',
				'Cluster Size = 4096',
				'',
				'----------',
				'Path = Windows\\notes.txt',
				'Folder = -',
				'Size = 12',
				'',
			].join('\n'),
		);
		expect(listing.type).toBe('NTFS');
		expect(listing.properties['Cluster Size']).toBe('4096');
		expect(listing.entries[0]).toMatchObject({ path: 'Windows/notes.txt', folder: false, size: 12 });
	});

	it('marks folders by the Folder field too', () => {
		const listing = parseListing('--\nType = Rar5\n\n----------\nPath = a\nFolder = +\nSize = 0\n');
		expect(listing.entries[0].folder).toBe(true);
	});

	it('handles an archive with no entries', () => {
		expect(parseListing('--\nPath = e.zip\nType = zip\n').entries).toEqual([]);
	});

	it('rejects output without an archive type', () => {
		expect(() => parseListing('Scanning…\nERROR: Cannot open the file as archive')).toThrow(
			/didn’t recognise/,
		);
	});
});

describe('isNestedArchive', () => {
	it('spots archives, images and partitions', () => {
		expect(isNestedArchive({ path: 'a/b.tar.gz', folder: false })).toBe(true);
		expect(isNestedArchive({ path: 'disk.vhdx', folder: false })).toBe(true);
		expect(isNestedArchive({ path: '0.ntfs', folder: false })).toBe(true);
		expect(isNestedArchive({ path: '2.img', folder: false })).toBe(true);
		expect(isNestedArchive({ path: 'notes.txt', folder: false })).toBe(false);
		expect(isNestedArchive({ path: 'x.zip', folder: true })).toBe(false);
	});
});

describe('safeEntryPath', () => {
	it('drops absolute parts and parent references', () => {
		expect(safeEntryPath('/etc/passwd')).toBe('etc/passwd');
		expect(safeEntryPath('../../x/./y')).toBe('x/y');
		expect(safeEntryPath('a\\b')).toBe('a/b');
		expect(safeEntryPath('../..')).toBeUndefined();
	});
});

describe('explainFailure', () => {
	it('tells a missing password from a wrong one', () => {
		expect(explainFailure('ERROR: Wrong password : a.txt', true)).toBe('That password is wrong.');
		expect(explainFailure('Can not open encrypted archive. Wrong password?', false)).toMatch(
			/Enter its password/,
		);
	});

	it('explains damage, unknown formats and other errors', () => {
		expect(explainFailure('ERROR: Unexpected end of archive', false)).toMatch(/damaged/);
		expect(explainFailure('ERROR: x : Cannot open the file as archive', false)).toMatch(/didn’t recognise/);
		expect(explainFailure('ERROR: Something odd', false)).toBe('7-Zip: Something odd');
		expect(explainFailure('', false)).toMatch(/couldn’t read/);
	});
});

describe('createSwitches', () => {
	it('encrypts 7z contents and, optionally, names', () => {
		expect(createSwitches({ format: '7z', password: 'pw', encryptNames: true, level: 5 })).toEqual([
			'-t7z',
			'-mx=5',
			'-ppw',
			'-mhe=on',
		]);
	});

	it('uses AES-256 for ZIP and clamps the level', () => {
		expect(createSwitches({ format: 'zip', password: 'pw', encryptNames: true, level: 12 })).toEqual([
			'-tzip',
			'-mx=9',
			'-ppw',
			'-mem=AES256',
		]);
	});

	it('leaves encryption off without a password', () => {
		expect(createSwitches({ format: '7z', password: '', encryptNames: true, level: 0 })).toEqual([
			'-t7z',
			'-mx=0',
		]);
	});
});
