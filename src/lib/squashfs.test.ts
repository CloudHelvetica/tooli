import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import xz from 'xz-decompress';
import { describe, expect, it } from 'vitest';
import { Squashfs, SquashfsError } from './squashfs';

// Made with: mksquashfs root NAME.sqfs -comp gzip|xz|zstd -b 4096 -all-root
const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/squashfs', name)));
const unxz = async (data: Uint8Array) =>
	new Uint8Array(
		await new Response(
			new xz.XzReadableStream(new Blob([data as Uint8Array<ArrayBuffer>]).stream()),
		).arrayBuffer(),
	);
const module = Uint8Array.from({ length: 10_000 }, (_, i) => (i * 7) % 251);

describe.each(['gzip', 'xz', 'zstd'])('SquashFS with %s', (compression) => {
	const image = () => new Squashfs(fixture(`${compression}.sqfs`), { xz: unxz });

	it('lists files, folders and symlinks', async () => {
		const entries = await image().entries();
		expect(entries.map((entry) => entry.path)).toEqual([
			'link',
			'modules',
			'modules/7.3.7-1-lts',
			'modules/7.3.7-1-lts/kernel',
			'modules/7.3.7-1-lts/kernel/drivers',
			'modules/7.3.7-1-lts/kernel/drivers/input',
			'modules/7.3.7-1-lts/kernel/drivers/input/evdev.ko',
			'modules/7.3.7-1-lts/modules.dep',
			'small.txt',
		]);
		expect(entries[0]).toMatchObject({ type: 'symlink', target: 'small.txt' });
	});

	it('reads files made of blocks and fragments', async () => {
		const fs = image();
		expect(await fs.read('modules/7.3.7-1-lts/kernel/drivers/input/evdev.ko')).toEqual(module);
		expect(new TextDecoder().decode(await fs.read('small.txt'))).toBe('hello squashfs\n');
		expect(new TextDecoder().decode(await fs.read('/modules/7.3.7-1-lts/modules.dep'))).toMatch(
			/^kernel\/drivers/,
		);
		await expect(fs.read('nope')).rejects.toThrow(SquashfsError);
	});
});

it('refuses other files', () => {
	expect(() => new Squashfs(new Uint8Array(200))).toThrow(/not a SquashFS/);
});
