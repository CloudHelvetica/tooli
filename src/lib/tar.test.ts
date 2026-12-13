import { describe, expect, it } from 'vitest';
import { TarError, isTar, readTar } from './tar';
import { makeTar } from './testing/tar';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('readTar', () => {
	it('lists files, directories and links with their contents', () => {
		const archive = makeTar([
			{ name: 'etc/', flag: '5' },
			{ name: 'etc/hostname', data: 'box\n', mode: 0o600 },
			{ name: 'bin/sh', flag: '2', linkname: '/bin/busybox' },
			{ name: 'bin/ash', flag: '1', linkname: 'bin/busybox' },
		]);
		const entries = [...readTar(archive)];
		expect(entries.map((e) => [e.name, e.type, e.linkname])).toEqual([
			['etc', 'directory', ''],
			['etc/hostname', 'file', ''],
			['bin/sh', 'symlink', '/bin/busybox'],
			['bin/ash', 'hardlink', 'bin/busybox'],
		]);
		expect(text(entries[1]!.data)).toBe('box\n');
		expect(entries[1]!.mode).toBe(0o600);
	});

	it('strips a leading ./ and keeps byte ranges that tile the archive', () => {
		const archive = makeTar([{ name: './a', data: 'x'.repeat(600) }, { name: './b' }]);
		const [a, b] = [...readTar(archive)];
		expect(a!.name).toBe('a');
		expect([a!.start, a!.end, b!.start, b!.end]).toEqual([0, 512 * 3, 512 * 3, 512 * 4]);
	});

	it('reads long names from pax and GNU headers, and counts those headers as part of the entry', () => {
		const long = `${'deep/'.repeat(30)}file.txt`;
		const pax = [...readTar(makeTar([{ name: long, data: 'p' }]))];
		const gnu = [...readTar(makeTar([{ name: long, data: 'g', longName: 'gnu' }]))];
		expect(pax[0]!.name).toBe(long);
		expect(gnu[0]!.name).toBe(long);
		expect(pax[0]!.start).toBe(0);
		expect(pax[0]!.end).toBe(512 * 4);
	});

	it('rejects data that is not a tar archive, and archives cut short', () => {
		expect(isTar(new Uint8Array(1024).fill(65))).toBe(false);
		expect(() => [...readTar(new Uint8Array(1024).fill(65))]).toThrow(TarError);
		const archive = makeTar([{ name: 'big', data: 'z'.repeat(2000) }], { end: false });
		expect(() => [...readTar(archive.subarray(0, 1024))]).toThrow(/cut short/);
	});

	it('stops at the end-of-archive blocks', () => {
		const archive = makeTar([{ name: 'one', data: '1' }]);
		expect(isTar(archive)).toBe(true);
		expect([...readTar(archive)]).toHaveLength(1);
	});
});
