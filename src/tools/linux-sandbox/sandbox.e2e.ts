/**
 * Boots the built Linux image in v86 under Node, the way the page does, and checks the guest
 * scripts and the file channel end to end. Run with `npm run test:sandbox` after a build.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { PackageFiles } from '~/integrations/linux-packages';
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
const packagesOut = join(cache, 'packages/out');
const packageBuilds = existsSync(packagesOut) ? readdirSync(packagesOut) : [];
const packagesDir = join(packagesOut, packageBuilds[0] ?? 'missing');

describe.skipIf(builds.length !== 1)('Linux sandbox image', () => {
	let emulator: InstanceType<typeof V86>;
	let pump: ReturnType<typeof setInterval>;
	let screen = '';
	/** The VGA modes the guest set: [width, height, bpp]. */
	const sizes: number[][] = [];
	const downloads: [string, Uint8Array][] = [];
	const fetched: string[] = [];
	/** Answers the guest's `get` as Machine.get does, from files on disk and fake URLs. */
	const channel: Channel = new Channel({
		download: (name, data) => downloads.push([name, data]),
		get: async (token, kind, arg) => {
			let error: string | undefined;
			try {
				if (kind === 'url') {
					const [, url, path] = /^(\S+) (\/.*)$/.exec(arg)!;
					fetched.push(url!);
					if (url!.includes('missing')) throw new Error('Not found (404).');
					await channel.request('FILE', '644', path!, [new TextEncoder().encode(`fetched ${url}\n`)]);
				} else if (kind === 'apk-index') {
					for (const repo of ['main', 'community']) {
						const path = `${repo}/x86/APKINDEX.tar.gz`;
						await channel.request('FILE', '644', `/var/lib/tooli/repo/${path}`, [
							readFileSync(join(packagesDir, path)),
						]);
					}
				} else if (kind === 'apk') {
					const files = JSON.parse(readFileSync(join(packagesDir, 'packages.json'), 'utf8')) as PackageFiles;
					const found = files[arg];
					if (!found) throw new Error(`${arg} isn't offered.`);
					fetched.push(arg);
					const path = `${found.repo}/x86/${arg}`;
					await channel.request('FILE', '644', `/var/lib/tooli/repo/${path}`, [
						readFileSync(join(packagesDir, path)),
					]);
				}
			} catch (cause) {
				error = (cause as Error).message;
			}
			await channel.answer(token, error);
		},
	});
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

	/** Starts v86 on the image, or on a saved state, and connects the terminal and channel. */
	function boot(state?: ArrayBuffer) {
		emulator = new V86({
			wasm_path: join(dir, 'v86.wasm'),
			bios: { buffer: file('seabios.bin') },
			vga_bios: { buffer: file('vgabios.bin') },
			...(state
				? { initial_state: { buffer: state } }
				: { bzimage: { buffer: file('vmlinuz') }, initrd: { buffer: file('initrd.img') } }),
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
		emulator.add_listener('screen-set-size', (size: number[]) => sizes.push(size));
	}

	beforeAll(async () => {
		boot();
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

	it('fetches URLs through the page, and reports what failed', async () => {
		await run(
			'cd /tmp && fetch example.com/a/b.txt?x=1 && cat b.txt',
			/fetched https:\/\/example\.com\/a\/b\.txt\?x=1/,
		);
		await run(
			'fetch https://example.com/missing /tmp/m; echo "status=$?"',
			/Not found \(404\)\.\r\nstatus=1/,
		);
	});

	it.skipIf(packageBuilds.length !== 1)(
		'installs packages with apk, from the files the page serves',
		async () => {
			await run('apk add jq 2>&1; echo "status=$?"', /status=0/);
			expect(fetched.some((name) => name.startsWith('jq-'))).toBe(true);
			await run('echo \'{"a":[1,2]}\' | jq -M -c .a', /\r\n\[1,2\]\r\n/);
			const missing = await run('apk add this-is-no-package 2>&1; echo "status=$?"', /status=1/);
			expect(missing).toMatch(/no such package|unable to select/i);
		},
	);

	it('loads the desktop drivers: keyboard, mouse and graphics card', async () => {
		const shown = await run(
			'for m in /lib/modules/tooli/desktop/*.ko; do insmod $m 2>/dev/null; done; ls /dev/dri; grep -E "Handlers|REL" /proc/bus/input/devices; echo drivers""-done',
			/drivers-done/,
		);
		expect(shown).toMatch(/card0/);
		expect(shown).toMatch(/Handlers=.*kbd.*event\d/);
		// The mouse: an event device that reports relative movement.
		expect(shown).toMatch(/Handlers=.*event\d[^\n]*\n[^\n]*B: REL=/);
	});

	it.skipIf(packageBuilds.length !== 1)(
		'starts the desktop',
		async () => {
			screen = '';
			type('desktop; echo "status=$?"\n');
			const shown = await waitFor(/status=\d/, 900_000);
			if (!/The desktop is running[\s\S]*status=0/.test(shown)) {
				const log = await run('tail -n 40 /var/log/desktop.log*; echo log""-end', /log-end/);
				expect.fail(`${shown.slice(-1500)}\n--- logs ---\n${log}`);
			}
			// The window manager and xterm start after X, slowly on this PC.
			let up = '';
			for (let i = 0; i < 36 && !/all-up/.test(up); i++) {
				up = await run(
					'pidof Xorg > /dev/null && pidof jwm > /dev/null && pidof xterm > /dev/null && echo all""-up || echo not""-yet',
					/all-up|not-yet/,
				);
				if (!/all-up/.test(up)) await new Promise((resolve) => setTimeout(resolve, 5000));
			}
			if (!/all-up/.test(up)) {
				const log = await run(
					'ps; tail -n 30 /var/log/desktop.log /var/log/Xorg.0.log; echo log""-end',
					/log-end/,
				);
				expect.fail(`Xorg, jwm and xterm aren't all running:\n${log}`);
			}
			expect(sizes.some(([width, height]) => width === 1024 && height === 768)).toBe(true);
		},
		1_000_000,
	);

	it('sets the clock when the page asks', async () => {
		channel.setTime(2_000_000_000);
		await new Promise((resolve) => setTimeout(resolve, 500));
		await run('date -u +%Y', /\r\n2033\r\n/);
	});

	it('resumes from a saved state with its files, and the channel still works', async () => {
		await run('echo kept > /root/kept.txt; sync; echo saved""-ok', /saved-ok/);
		while (!channel.idle) await new Promise((resolve) => setTimeout(resolve, 50));
		const state = await emulator.save_state();
		await emulator.destroy();
		screen = '';
		boot(state);
		// Input typed before the restored machine runs is lost.
		for (let i = 0; i < 600 && !emulator.is_running(); i++) await new Promise((r) => setTimeout(r, 100));
		expect(emulator.is_running()).toBe(true);
		channel.setTime(Date.now() / 1000);
		await run('cat /root/kept.txt', /\r\nkept\r\n/);
		await channel.request('FILE', '644', '/root/after-resume', [new TextEncoder().encode('yes\n')]);
		await run('cat /root/after-resume', /\r\nyes\r\n/);
	});
});
