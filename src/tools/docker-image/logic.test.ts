import { describe, expect, it } from 'vitest';
import type { TarItem } from '~/lib/tar-stream';
import {
	analyzeLayers,
	buildTree,
	cleanCommand,
	detectCompression,
	efficiency,
	ImageError,
	layerCommands,
	modeText,
	parseConfig,
	planImage,
	secretEnv,
	sensitiveReason,
} from './logic';

const file = (name: string, size = 10, extra: Partial<TarItem> = {}): TarItem => ({
	name,
	type: 'file',
	mode: 0o644,
	size,
	linkname: '',
	mtime: 0,
	offset: 0,
	...extra,
});
const dir = (name: string): TarItem => file(name, 0, { type: 'directory', mode: 0o755 });

describe('planImage', () => {
	const reader = (files: Record<string, unknown>) => async (path: string) => JSON.stringify(files[path]);

	it('reads a docker save archive', async () => {
		const files = {
			'manifest.json': [
				{ Config: 'abc.json', RepoTags: ['app:1.0'], Layers: ['l1/layer.tar', 'l2/layer.tar'] },
				{ Config: 'def.json', RepoTags: ['other:2'], Layers: [] },
			],
		};
		expect(await planImage(new Set(Object.keys(files)), reader(files))).toEqual({
			kind: 'docker',
			tags: ['app:1.0'],
			config: 'abc.json',
			layers: ['l1/layer.tar', 'l2/layer.tar'],
			others: ['other:2'],
		});
	});

	it('follows an OCI index through a platform index to the manifest', async () => {
		const files = {
			'index.json': {
				manifests: [
					{ digest: 'sha256:aaa', annotations: { 'io.containerd.image.name': 'docker.io/library/app:1' } },
				],
			},
			'blobs/sha256/aaa': {
				manifests: [
					{ digest: 'sha256:att', platform: { os: 'unknown', architecture: 'unknown' } },
					{ digest: 'sha256:bbb', platform: { os: 'linux', architecture: 'arm64' } },
					{ digest: 'sha256:ccc', platform: { os: 'linux', architecture: 'amd64' } },
				],
			},
			'blobs/sha256/bbb': {
				config: { digest: 'sha256:cfg' },
				layers: [{ digest: 'sha256:l1' }, { digest: 'sha256:l2' }],
			},
		};
		expect(await planImage(new Set(Object.keys(files)), reader(files))).toEqual({
			kind: 'oci',
			tags: ['docker.io/library/app:1'],
			config: 'blobs/sha256/cfg',
			layers: ['blobs/sha256/l1', 'blobs/sha256/l2'],
			others: ['linux/amd64'],
		});
	});

	it('treats a bare filesystem as one layer and rejects other tars', async () => {
		const rootfs = await planImage(new Set(['bin/sh', 'etc/passwd', 'usr/lib/x']), reader({}));
		expect(rootfs).toMatchObject({ kind: 'rootfs', layers: [''] });
		await expect(planImage(new Set(['photo.jpg']), reader({}))).rejects.toThrow(ImageError);
		await expect(planImage(new Set(['manifest.json']), async () => '{oops')).rejects.toThrow(/valid JSON/);
	});
});

describe('config', () => {
	it('tidies build commands', () => {
		expect(cleanCommand('/bin/sh -c #(nop)  CMD ["nginx"]')).toBe('CMD ["nginx"]');
		expect(cleanCommand('/bin/sh -c apt-get update && apt-get install -y curl')).toBe(
			'RUN apt-get update && apt-get install -y curl',
		);
		expect(cleanCommand('RUN /bin/sh -c npm ci # buildkit')).toBe('RUN npm ci');
		expect(cleanCommand('|1 VERSION=3 /bin/sh -c make')).toBe('RUN make');
		expect(cleanCommand('COPY . /app # buildkit')).toBe('COPY . /app');
	});

	it('parses the config and lines history up with layers', () => {
		const config = parseConfig(
			JSON.stringify({
				architecture: 'arm64',
				variant: 'v8',
				os: 'linux',
				created: '2026-01-02T03:04:05Z',
				config: {
					User: 'node',
					Env: ['PATH=/usr/bin', 'API_TOKEN=abc=def', 'EMPTY'],
					Cmd: ['node', 'server.js'],
					ExposedPorts: { '8080/tcp': {} },
					Labels: { maintainer: 'me' },
				},
				history: [
					{ created_by: '/bin/sh -c #(nop) ADD file:1 in /' },
					{ created_by: '/bin/sh -c #(nop)  ENV A=1', empty_layer: true },
					{ created_by: 'RUN /bin/sh -c npm ci # buildkit' },
				],
			}),
		);
		expect(config.architecture).toBe('arm64/v8');
		expect(config.env).toEqual([
			['PATH', '/usr/bin'],
			['API_TOKEN', 'abc=def'],
			['EMPTY', ''],
		]);
		expect(config.ports).toEqual(['8080/tcp']);
		expect(layerCommands(config, 2)).toEqual(['ADD file:1 in /', 'RUN npm ci']);
		expect(layerCommands(config, 3)).toEqual(['', 'ADD file:1 in /', 'RUN npm ci']);
		expect(layerCommands(undefined, 1)).toEqual(['']);
		expect(secretEnv(config.env)).toEqual(['API_TOKEN']);
		expect(secretEnv([['DB_PASSWORD_FILE', '/run/secrets/db']])).toEqual([]);
	});
});

describe('analyzeLayers', () => {
	const layers = [
		[
			dir('app'),
			file('app/a.txt', 100),
			file('app/b.txt', 50),
			file('etc/secret.key', 30),
			dir('cache'),
			file('cache/big', 1000),
		],
		[file('app/a.txt', 120), file('app/.wh.b.txt', 0), file('new.txt', 5)],
		[file('.wh.cache', 0), dir('etc'), file('etc/.wh..wh..opq', 0), file('etc/fresh', 7)],
	];
	const analysis = analyzeLayers(layers);

	it('builds the final filesystem', () => {
		expect([...analysis.final.keys()].sort()).toEqual(['app', 'app/a.txt', 'etc', 'etc/fresh', 'new.txt']);
		expect(analysis.final.get('app/a.txt')).toMatchObject({ layer: 1 });
		expect(analysis.finalBytes).toBe(132);
	});

	it('counts what each layer did', () => {
		expect(analysis.layers.map((l) => [l.added, l.changed, l.removed, l.bytes])).toEqual([
			[6, 0, 0, 1180],
			[1, 1, 1, 125],
			[2, 0, 3, 7],
		]);
		expect(analysis.layers[1]!.changes).toEqual([
			{ path: 'app/b.txt', kind: 'removed', size: 50, type: 'file' },
			{ path: 'app/a.txt', kind: 'changed', size: 120, type: 'file' },
			{ path: 'new.txt', kind: 'added', size: 5, type: 'file' },
		]);
	});

	it('finds bytes shipped but not used', () => {
		expect(analysis.wasted.map((w) => [w.path, w.size, w.reason, w.layer, w.by])).toEqual([
			['cache/big', 1000, 'removed', 0, 2],
			['app/a.txt', 100, 'replaced', 0, 1],
			['app/b.txt', 50, 'removed', 0, 1],
			['etc/secret.key', 30, 'removed', 0, 2],
		]);
		expect(analysis.wastedBytes).toBe(1180);
		expect(efficiency(analysis)).toBeCloseTo(1 - 1180 / 1312);
	});

	it('keeps a layer’s own files when it also carries an opaque marker', () => {
		const result = analyzeLayers([[file('d/old', 1)], [file('d/new', 2), file('d/.wh..wh..opq', 0)]]);
		expect([...result.final.keys()]).toEqual(['d/new']);
	});

	it('makes a folder tree with sizes, biggest first', () => {
		const tree = buildTree(analysis.final);
		expect(tree.size).toBe(132);
		expect(tree.files).toBe(3);
		expect(tree.children.map((c) => [c.name, c.folder, c.size])).toEqual([
			['app', true, 120],
			['etc', true, 7],
			['new.txt', false, 5],
		]);
	});
});

describe('findings', () => {
	it('flags files that often hold secrets, but not public certificates or test data', () => {
		expect(sensitiveReason('root/.ssh/id_rsa')).toBe('SSH private key');
		expect(sensitiveReason('app/.env')).toBe('Environment file');
		expect(sensitiveReason('app/.env.production')).toBe('Environment file');
		expect(sensitiveReason('app/.env.example')).toBe('');
		expect(sensitiveReason('root/.aws/credentials')).toBe('AWS credentials');
		expect(sensitiveReason('etc/nginx/server.key')).toBe('Private key or keystore');
		expect(sensitiveReason('app/.npmrc')).toMatch(/registry/);
		expect(sensitiveReason('etc/ssl/certs/ca.pem')).toBe('');
		expect(sensitiveReason('app/node_modules/x/test/server.key')).toBe('');
		expect(sensitiveReason('usr/bin/ls')).toBe('');
	});

	it('detects layer compression and formats modes', () => {
		expect(detectCompression(new Uint8Array([0x1f, 0x8b, 8, 0]))).toBe('gzip');
		expect(detectCompression(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd]))).toBe('zstd');
		expect(detectCompression(new Uint8Array([0x75, 0x73, 0x74, 0x61]))).toBe('none');
		expect(modeText(file('x', 1, { mode: 0o755 }))).toBe('-rwxr-xr-x');
		expect(modeText(file('x', 1, { mode: 0o4755 }))).toBe('-rwsr-xr-x');
		expect(modeText(dir('d'))).toBe('drwxr-xr-x');
	});
});
