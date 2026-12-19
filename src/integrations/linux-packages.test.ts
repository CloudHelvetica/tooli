import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { makeTar } from '~/lib/testing/tar';
import { fileName, parseIndex, readIndexArchive, resolvePackages } from './linux-packages';

const INDEX = `C:Q1abc=
P:python3
V:3.12.9-r0
A:x86
S:25000
I:90000
D:so:libc.musl-x86.so.1 so:libffi.so.8 !python2
p:cmd:python3=3.12.9-r0 py3=3.12.9-r0

P:musl
V:1.2.5-r9
S:400000
p:so:libc.musl-x86.so.1=1

P:libffi
V:3.4.6-r0
S:20000
p:so:libffi.so.8=8.1.4

P:python3-pyc
V:3.12.9-r0
S:3000
i:python3=3.12.9-r0 pyc

P:pyc
V:3.12.9-r0
S:100

P:bash
V:5.2.37-r0
S:500000
D:/bin/sh readline>=8

P:busybox-binsh
V:1.37.0-r1
S:2000
k:100
p:/bin/sh cmd:sh=1.37.0-r1

P:dash-binsh
V:0.5-r0
S:2000
k:60
p:/bin/sh

P:readline
V:8.2-r0
S:100000

P:bash-doc
V:5.2.37-r0
S:1000
i:docs bash=5.2.37-r0
`;

describe('parseIndex', () => {
	it('reads names, versions, sizes and relations', () => {
		const entries = parseIndex(INDEX, 'main');
		expect(entries).toHaveLength(10);
		const python = entries[0]!;
		expect(python).toMatchObject({ name: 'python3', version: '3.12.9-r0', repo: 'main', size: 25000 });
		expect(python.depends).toEqual(['so:libc.musl-x86.so.1', 'so:libffi.so.8', '!python2']);
		expect(fileName(python)).toBe('python3-3.12.9-r0.apk');
	});
});

describe('readIndexArchive', () => {
	it('finds APKINDEX after the signature archive', () => {
		const signature = makeTar(
			[{ name: '.SIGN.RSA.alpine-devel@lists.alpinelinux.org.rsa.pub', data: 'sig' }],
			{ end: false },
		);
		// Alpine strips the end blocks from the signature archive before concatenating.
		const index = makeTar([
			{ name: 'DESCRIPTION', data: 'v3.25' },
			{ name: 'APKINDEX', data: INDEX },
		]);
		const archive = new Uint8Array([...gzipSync(signature), ...gzipSync(index)]);
		expect(readIndexArchive(archive)).toBe(INDEX);
	});
});

describe('resolvePackages', () => {
	const entries = parseIndex(INDEX, 'main');
	const names = (roots: string[]) =>
		resolvePackages(entries, roots)
			.packages.map((entry) => entry.name)
			.sort();

	it('follows shared-library and virtual dependencies, preferring the higher priority', () => {
		expect(names(['bash'])).toEqual(['bash', 'busybox-binsh', 'readline']);
		expect(names(['python3'])).toEqual(['libffi', 'musl', 'python3']);
	});

	it('adds packages apk would install by itself, but only when their conditions are met', () => {
		expect(names(['python3', 'pyc'])).toContain('python3-pyc');
		expect(names(['bash'])).not.toContain('bash-doc');
	});

	it('reports roots that have no package', () => {
		expect(resolvePackages(entries, ['bash', 'nope']).missing).toEqual(['nope']);
	});
});
