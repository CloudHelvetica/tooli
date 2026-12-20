/**
 * Boots the one-click systems (src/integrations/distros.ts) in v86 under Node and waits for
 * their desktop's graphics mode. Run with `npm run test:sandbox` after a build.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { V86 } from 'v86';
import { describe, expect, it } from 'vitest';
import { DISTROS } from '~/integrations/distros';
import { driveFor } from './disk';

const bios = join(process.cwd(), 'src/tools/linux-sandbox/bios');
const buffer = (path: string) => new Uint8Array(readFileSync(path)).buffer;

describe.each(DISTROS)('$title', (distro) => {
	const iso = join(process.cwd(), '.cache/distros', distro.file);

	it.skipIf(!existsSync(iso))('boots to a graphical desktop', async () => {
		const emulator = new V86({
			wasm_path: join(process.cwd(), 'node_modules/v86/build/v86.wasm'),
			bios: { buffer: buffer(join(bios, 'seabios.bin')) },
			vga_bios: { buffer: buffer(join(bios, 'vgabios.bin')) },
			[driveFor(distro.file, 0)]: { buffer: buffer(iso) },
			memory_size: distro.memoryMB * 1024 * 1024,
			vga_memory_size: 16 * 1024 * 1024,
			autostart: true,
			disable_speaker: true,
		});
		try {
			const sizes: number[][] = [];
			emulator.add_listener('screen-set-size', (size: number[]) => sizes.push(size));
			const start = Date.now();
			// A desktop switches the VGA to a high-colour mode of 640x480 or more.
			const desktop = () =>
				sizes.some(([width, height, bpp]) => bpp! >= 15 && width! >= 640 && height! >= 480);
			while (!desktop()) {
				if (Date.now() - start > 280_000) break;
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
			expect(sizes.at(-1), `screen modes: ${JSON.stringify(sizes)}`).toSatisfy(() => desktop());
		} finally {
			await emulator.destroy();
		}
	});
});
