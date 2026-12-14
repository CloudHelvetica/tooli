import { describe, expect, it } from 'vitest';
import { S_IFCHR, S_IFDIR, S_IFLNK, S_IFREG, readCpio, writeCpio } from './cpio';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('writeCpio', () => {
	it('round-trips folders, files, symlinks and device nodes', () => {
		const archive = writeCpio([
			{ name: 'dev', mode: S_IFDIR | 0o755 },
			{ name: 'dev/console', mode: S_IFCHR | 0o600, major: 5, minor: 1 },
			{ name: 'init', mode: S_IFREG | 0o755, data: bytes('#!/bin/sh\n') },
			{ name: 'bin/sh', mode: S_IFLNK | 0o777, data: bytes('/bin/busybox') },
		]);
		const entries = [...readCpio(archive)];
		expect(entries.map((e) => [e.name, e.mode.toString(8), new TextDecoder().decode(e.data)])).toEqual([
			['dev', '40755', ''],
			['dev/console', '20600', ''],
			['init', '100755', '#!/bin/sh\n'],
			['bin/sh', '120777', '/bin/busybox'],
		]);
	});

	it('writes the newc header layout with 4-byte alignment and a trailer', () => {
		const archive = writeCpio([{ name: 'a', mode: S_IFREG | 0o644, data: bytes('xyz') }]);
		const text = new TextDecoder().decode(archive);
		expect(text.startsWith('070701')).toBe(true);
		// 110-byte header + "a\0" → padded to 112; 3 bytes of data → padded to 4.
		expect(text.slice(112, 115)).toBe('xyz');
		expect(text.slice(116, 122)).toBe('070701');
		expect(text).toContain('TRAILER!!!');
		expect(archive.length % 4).toBe(0);
		// Device numbers go in the rdev fields.
		const dev = new TextDecoder().decode(writeCpio([{ name: 'c', mode: S_IFCHR, major: 5, minor: 1 }]));
		expect(dev.slice(6 + 9 * 8, 6 + 11 * 8)).toBe('0000000500000001');
	});

	it('rejects data that is not cpio', () => {
		expect(() => [...readCpio(new Uint8Array(200))]).toThrow(/newc/);
	});
});
