import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readTar } from '~/lib/tar';
import { makeTar, type TarSpec } from '~/lib/testing/tar';
import { concatBytes } from '~/lib/zip';
import {
	ImageError,
	decompressLayer,
	flattenLayers,
	imageName,
	launcher,
	readImage,
	shellQuote,
	type ImageConfig,
} from './image';

const json = (value: unknown) => JSON.stringify(value);

function config(architecture = '386', extra: object = {}) {
	return json({
		architecture,
		os: 'linux',
		config: { Env: ['PATH=/usr/bin:/bin'], Cmd: ['/bin/sh'], WorkingDir: '/srv', ...extra },
	});
}

function dockerSave(layers: Uint8Array[], arch = '386', tags: string[] | null = ['alpine:3.20']): Uint8Array {
	const entries: TarSpec[] = [
		{ name: 'abc.json', data: config(arch) },
		...layers.map((layer, i) => ({ name: `l${i}/layer.tar`, data: layer })),
		{
			name: 'manifest.json',
			data: json([{ Config: 'abc.json', RepoTags: tags, Layers: layers.map((_, i) => `l${i}/layer.tar`) }]),
		},
	];
	return makeTar(entries);
}

const names = (parts: Uint8Array[]) => [...readTar(concatBytes(parts))].map((entry) => entry.name);

describe('readImage', () => {
	it('reads a docker save archive', () => {
		const layer = makeTar([{ name: 'bin/', flag: '5' }]);
		const image = readImage(dockerSave([layer]));
		expect(image).toMatchObject({
			name: 'alpine-3.20',
			tag: 'alpine:3.20',
			architecture: '386',
			cmd: ['/bin/sh'],
			workingDir: '/srv',
			env: ['PATH=/usr/bin:/bin'],
		});
		expect(image.layers).toHaveLength(1);
		expect(image.layers[0]).toEqual(layer);
	});

	it('reads an OCI layout and picks the linux/386 image from a multi-platform index', () => {
		const layer = makeTar([{ name: 'hello', data: 'hi' }]);
		const blob = (hex: string, data: string | Uint8Array): TarSpec => ({ name: `blobs/sha256/${hex}`, data });
		const archive = makeTar([
			blob('c0', config('386')),
			blob('11', layer),
			blob('a1', json({ config: { digest: 'sha256:c0' }, layers: [{ digest: 'sha256:11' }] })),
			blob(
				'f0',
				json({
					manifests: [
						{ digest: 'sha256:a2', platform: { architecture: 'amd64', os: 'linux' } },
						{ digest: 'sha256:a1', platform: { architecture: '386', os: 'linux' } },
					],
				}),
			),
			{
				name: 'index.json',
				data: json({
					manifests: [
						{
							digest: 'sha256:f0',
							annotations: { 'io.containerd.image.name': 'docker.io/library/busybox:latest' },
						},
					],
				}),
			},
		]);
		const image = readImage(archive);
		expect(image.name).toBe('busybox');
		expect(image.layers[0]).toEqual(layer);
	});

	it('explains how to get a 386 image when given another architecture', () => {
		expect(() => readImage(dockerSave([], 'amd64'))).toThrow(/for amd64.*--platform linux\/386/);
	});

	it('rejects files that are not image archives', () => {
		expect(() => readImage(new Uint8Array(2048).fill(1))).toThrow(ImageError);
		expect(() => readImage(makeTar([{ name: 'readme', data: 'x' }]))).toThrow(/no manifest\.json/);
		const missing = makeTar([
			{ name: 'abc.json', data: config() },
			{ name: 'manifest.json', data: json([{ Config: 'abc.json', Layers: ['gone/layer.tar'] }]) },
		]);
		expect(() => readImage(missing)).toThrow(/missing layer gone\/layer\.tar/);
	});

	it('names untagged images "image"', () => {
		expect(readImage(dockerSave([], '386', null)).name).toBe('image');
	});
});

describe('imageName', () => {
	it('makes a short, shell-safe name from a reference', () => {
		expect(imageName('docker.io/library/python:3.12-alpine')).toBe('python-3.12-alpine');
		expect(imageName('ghcr.io/acme/tools:latest')).toBe('acme-tools');
		expect(imageName('localhost:5000/My App:v1')).toBe('localhost-5000-my-app-v1');
		expect(imageName(undefined)).toBe('image');
	});
});

describe('decompressLayer', () => {
	it('gunzips compressed layers and passes plain ones through', async () => {
		const layer = makeTar([{ name: 'a', data: 'b' }]);
		expect(await decompressLayer(new Uint8Array(gzipSync(layer)))).toEqual(layer);
		expect(await decompressLayer(layer)).toBe(layer);
	});

	it('refuses zstd layers with an explanation', async () => {
		await expect(decompressLayer(Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd, 0]))).rejects.toThrow(/zstd/);
	});
});

describe('flattenLayers', () => {
	it('lets later layers replace files and keeps order', () => {
		const base = makeTar([
			{ name: 'etc/', flag: '5' },
			{ name: 'etc/motd', data: 'old' },
			{ name: 'etc/hosts', data: 'h' },
		]);
		const top = makeTar([{ name: 'etc/motd', data: 'new' }]);
		const result = flattenLayers([base, top]);
		const entries = [...readTar(concatBytes(result.parts))];
		expect(entries.map((e) => e.name)).toEqual(['etc', 'etc/hosts', 'etc/motd']);
		expect(new TextDecoder().decode(entries[2]!.data)).toBe('new');
		expect(result.files).toBe(2);
		expect(result.size).toBe(concatBytes(result.parts).length);
	});

	it('applies whiteouts and opaque directories to the layers below only', () => {
		const base = makeTar([
			{ name: 'app/', flag: '5' },
			{ name: 'app/old.txt', data: '1' },
			{ name: 'app/sub/', flag: '5' },
			{ name: 'app/sub/x', data: '2' },
			{ name: 'cache/', flag: '5' },
			{ name: 'cache/a', data: '3' },
			{ name: 'keep', data: '4' },
		]);
		const top = makeTar([
			{ name: 'app/.wh.old.txt' },
			{ name: 'app/.wh.sub' },
			{ name: 'cache/new', data: '5' },
			{ name: 'cache/.wh..wh..opq' },
		]);
		expect(names(flattenLayers([base, top]).parts)).toEqual(['app', 'cache', 'keep', 'cache/new']);
	});

	it('drops hard links whose target was deleted and puts the rest last', () => {
		const base = makeTar([
			{ name: 'bin/busybox', data: 'elf' },
			{ name: 'bin/ash', flag: '1', linkname: 'bin/busybox' },
			{ name: 'bin/gone', data: 'x' },
			{ name: 'bin/link-to-gone', flag: '1', linkname: 'bin/gone' },
			{ name: 'zz', data: 'z' },
		]);
		const top = makeTar([{ name: 'bin/.wh.gone' }]);
		const result = flattenLayers([base, top]);
		expect(names(result.parts)).toEqual(['bin/busybox', 'zz', 'bin/ash']);
		expect(result.droppedLinks).toBe(1);
	});

	it('skips entries that would escape the root', () => {
		const layer = makeTar([
			{ name: '../evil', data: 'x' },
			{ name: 'ok', data: 'y' },
		]);
		expect(names(flattenLayers([layer]).parts)).toEqual(['ok']);
	});
});

describe('launcher', () => {
	const image: ImageConfig = {
		name: 'py',
		tag: 'python:3.12',
		architecture: '386',
		os: 'linux',
		env: ['PATH=/usr/local/bin:/usr/bin:/bin', "GREETING=it's here"],
		entrypoint: ['docker-entrypoint.sh'],
		cmd: ['python3'],
		workingDir: '/app',
		user: 'app',
	};

	it('writes a script that follows ENTRYPOINT and CMD rules', () => {
		const script = launcher(image);
		expect(script).toContain('[ $# -gt 0 ] || set -- python3');
		expect(script).toContain('set -- docker-entrypoint.sh "$@"');
		expect(script).toContain(`'GREETING=it'\\''s here'`);
		expect(script).toContain('HOME=/root');
		expect(script).toContain('exec /usr/lib/tooli/enter py /app');
		expect(script).toContain('runs it as root');
	});

	it('quotes words for the shell', () => {
		expect(shellQuote('plain-word_1.2')).toBe('plain-word_1.2');
		expect(shellQuote('two words')).toBe(`'two words'`);
		expect(shellQuote(`$(rm -rf /)`)).toBe(`'$(rm -rf /)'`);
	});
});
