/**
 * Boots the built Linux image in v86 under Node, the way the page does, and checks the guest
 * scripts and the file channel end to end. Run with `npm run test:sandbox` after a build.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { V86 } from 'v86';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTar } from '~/lib/testing/tar';
import { Channel } from './channel';
import { decompressLayer, flattenLayers, launcher, readImage } from './image';

const cache = join(process.cwd(), '.cache/linux-image');
const out = join(cache, 'out');
const builds = existsSync(out) ? readdirSync(out) : [];
const dir = join(out, builds[0] ?? 'missing');
const file = (name: string) => new Uint8Array(readFileSync(join(dir, name))).buffer;
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

describe.skipIf(builds.length !== 1)('Linux sandbox image', () => {
	let emulator: InstanceType<typeof V86>;
	let pump: ReturnType<typeof setInterval>;
	let screen = '';
	const downloads: [string, Uint8Array][] = [];
	const channel = new Channel({ download: (name, data) => downloads.push([name, data]) });
	const type = (text: string) => emulator.serial0_send(text);

	async function waitFor(pattern: RegExp, ms = 60_000): Promise<string> {
		const start = Date.now();
		while (!pattern.test(screen)) {
			if (Date.now() - start > ms)
				throw new Error(`Timed out waiting for ${pattern}: ${JSON.stringify(screen.slice(-600))}`);
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		return screen;
	}

	/** Types a command on a fresh screen and waits for its output. */
	async function run(command: string, pattern: RegExp): Promise<string> {
		screen = '';
		type(`${command}\n`);
		return waitFor(pattern);
	}

	beforeAll(async () => {
		emulator = new V86({
			wasm_path: join(dir, 'v86.wasm'),
			bios: { buffer: file('seabios.bin') },
			vga_bios: { buffer: file('vgabios.bin') },
			bzimage: { buffer: file('vmlinuz') },
			initrd: { buffer: file('initrd.img') },
			cmdline: 'console=ttyS0 quiet tooli.size=100x30',
			memory_size: 512 * 1024 * 1024,
			virtio_console: { type: 'none' },
			autostart: true,
			disable_speaker: true,
		});
		// Typed for port 0 only in v86.d.ts; ports 1-3 send the same events.
		(emulator.add_listener as (event: string, listener: (bytes: Uint8Array) => void) => void)(
			'virtio-console1-output-bytes',
			(bytes) => channel.receive(bytes),
		);
		emulator.add_listener('serial0-output-byte', (byte) => (screen += String.fromCharCode(byte)));
		// The same flow control as Machine.pump in machine.ts.
		pump = setInterval(() => {
			// Before the emulator has started, v86 has no CPU yet.
			const internals = emulator as unknown as { v86?: { cpu?: { devices?: Record<string, any> } } };
			const queue = internals.v86?.cpu?.devices?.virtio_console?.virtio?.queues?.[4];
			if (!queue?.is_configured()) return;
			let sent = false;
			while (channel.busy && queue.has_request()) {
				const request = queue.pop_request();
				request.set_next_blob(channel.pull(request.length_writable)!);
				queue.push_reply(request);
				sent = true;
			}
			if (sent) queue.flush_replies();
		}, 2);
		await waitFor(/sandbox:~# /);
		await channel.ready;
	});

	afterAll(async () => {
		clearInterval(pump);
		await emulator?.destroy();
	});

	it('boots to a shell with the welcome text and the terminal size from the page', async () => {
		expect(screen).toContain('Welcome to the Linux sandbox');
		await run('stty size; echo $TERM $HOME', /30 100\r\nxterm-256color \/root/);
	});

	it('resizes the terminal when the page asks', async () => {
		channel.resize(120, 40);
		await new Promise((resolve) => setTimeout(resolve, 500));
		await run('stty size', /40 120/);
	});

	it('receives files, and reports failures without losing the channel', async () => {
		await channel.request('FILE', '644', '/root/my notes.txt', [new TextEncoder().encode('hello\n')]);
		await run('cat "/root/my notes.txt"', /\r\nhello\r\n/);
		await expect(channel.request('FILE', '644', '/proc/nope/x', [new Uint8Array(3)])).rejects.toThrow(
			/could not write/,
		);
		await channel.request('FILE', '600', '/root/after', [new Uint8Array(70_000).fill(7)]);
		await run('stat -c "%a %s" /root/after', /600 70000/);
	});

	it('imports a container image and runs it with its environment, folder and deletions', async () => {
		const rootfs = readdirSync(join(cache, 'downloads')).find((name) => name.includes('minirootfs'))!;
		const top = makeTar([
			{ name: 'etc/.wh.issue' },
			{ name: 'app/', flag: '5' },
			{ name: 'app/hello.sh', data: '#!/bin/sh\necho "hi from $(pwd) as $GREETING"\n', mode: 0o755 },
		]);
		const config = {
			architecture: '386',
			os: 'linux',
			config: {
				Env: ['PATH=/usr/bin:/bin', 'GREETING=it works'],
				Cmd: ['/app/hello.sh'],
				WorkingDir: '/app',
			},
		};
		const archive = makeTar([
			{ name: 'c.json', data: JSON.stringify(config) },
			{ name: 'l1/layer.tar', data: gunzipSync(readFileSync(join(cache, 'downloads', rootfs))) },
			{ name: 'l2/layer.tar', data: top },
			{
				name: 'manifest.json',
				data: JSON.stringify([
					{ Config: 'c.json', RepoTags: ['demo:1'], Layers: ['l1/layer.tar', 'l2/layer.tar'] },
				]),
			},
		]);
		const image = readImage(archive);
		const flat = flattenLayers(await Promise.all(image.layers.map(decompressLayer)));
		const target = `/var/lib/tooli/images/${image.name}`;
		await channel.request('FILE', '755', `${target}/run`, [new TextEncoder().encode(launcher(image))]);
		await channel.request('UNTAR', '-', `${target}/rootfs`, flat.parts);

		await run('images', /demo-1/);
		await run('run demo-1', /hi from \/app as it works/);
		const inside = await run("run demo-1 sh -c 'ls /etc/issue; echo host=$HOSTNAME'", /host=demo-1/);
		expect(inside).toMatch(/No such file/);
		// Nothing stays mounted, so importing again can't delete the real /dev.
		await run('mount | grep -c images; test -c /dev/null && echo dev""-ok', /\r\n0\r\ndev-ok/);
		await channel.request('UNTAR', '-', `${target}/rootfs`, flat.parts);
		await run('run demo-1 true && echo again""-ok; test -c /dev/null && echo dev""-ok', /again-ok\r\ndev-ok/);
	});

	it('sends files and folders to the page, following symlinks', async () => {
		const shown = await run(
			'head -c 300000 /dev/urandom > /root/blob; sha256sum /root/blob; download /root/blob /etc/os-release /etc/apk',
			/Sent apk\.tar/,
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(downloads.map(([name]) => name)).toEqual(['blob', 'os-release', 'apk.tar']);
		expect(sha256(downloads[0]![1])).toBe(/([0-9a-f]{64}) {2}\/root\/blob/.exec(shown)![1]);
		expect(new TextDecoder().decode(downloads[1]![1])).toMatch(/^NAME="Alpine Linux"[\s\S]*\n$/);
	});
});
