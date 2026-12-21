import { describe, expect, it } from 'vitest';
import { TarError } from './tar';
import { blobCursor, streamCursor, walkTar, type ByteCursor, type TarItem } from './tar-stream';
import { makeTar } from './testing/tar';

const long = `${'deep/'.repeat(30)}file.txt`;
const archive = makeTar([
	{ name: 'etc/', flag: '5' },
	{ name: './etc/hostname', data: 'tooli\n', mode: 0o600 },
	{ name: 'bin/sh', flag: '2', linkname: 'busybox' },
	{ name: long, data: 'x'.repeat(1000) },
	{ name: long.replace('file', 'gnu'), data: 'y', longName: 'gnu' },
]);

async function all(cursor: ByteCursor): Promise<TarItem[]> {
	const out: TarItem[] = [];
	for await (const item of walkTar(cursor)) out.push(item);
	return out;
}

const chunked = (data: Uint8Array, size: number) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			for (let i = 0; i < data.length; i += size) controller.enqueue(data.slice(i, i + size));
			controller.close();
		},
	});

describe('walkTar', () => {
	it('lists entries from a Blob with the offsets of their contents', async () => {
		const items = await all(blobCursor(new Blob([archive as Uint8Array<ArrayBuffer>]), 600));
		expect(items.map((i) => [i.name, i.type, i.size])).toEqual([
			['etc', 'directory', 0],
			['etc/hostname', 'file', 6],
			['bin/sh', 'symlink', 0],
			[long, 'file', 1000],
			[long.replace('file', 'gnu'), 'file', 1],
		]);
		expect(items[1]!.mode).toBe(0o600);
		expect(items[2]!.linkname).toBe('busybox');
		for (const item of items.filter((i) => i.size)) {
			const first = String.fromCharCode(archive[item.offset]!);
			expect(first).toBe(item.name.endsWith('hostname') ? 't' : item.size === 1000 ? 'x' : 'y');
		}
	});

	it('gives the same result from a stream in awkward chunk sizes', async () => {
		const fromBlob = await all(blobCursor(new Blob([archive as Uint8Array<ArrayBuffer>])));
		for (const size of [1, 7, 511, 513, 100000]) {
			expect(await all(streamCursor(chunked(archive, size)))).toEqual(fromBlob);
		}
	});

	it('reads a gzipped archive through DecompressionStream', async () => {
		const gz = new Blob([archive as Uint8Array<ArrayBuffer>])
			.stream()
			.pipeThrough(new CompressionStream('gzip'));
		const bytes = new Uint8Array(await new Response(gz).arrayBuffer());
		const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
		expect((await all(streamCursor(stream))).length).toBe(5);
	});

	it('rejects other data and stops at a truncated end', async () => {
		await expect(all(blobCursor(new Blob([new Uint8Array(600).fill(7)])))).rejects.toThrow(TarError);
		const cut = archive.subarray(0, 512 * 3 + 100);
		expect((await all(blobCursor(new Blob([cut as Uint8Array<ArrayBuffer>])))).map((i) => i.name)).toEqual([
			'etc',
			'etc/hostname',
		]);
	});
});
