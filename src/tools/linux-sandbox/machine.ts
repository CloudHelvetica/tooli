/**
 * Runs the sandbox in the browser: downloads the boot files (cached by the service worker after
 * the first time), starts v86 and connects its serial console and file channel. Browser only.
 */
import type { LinuxImage } from '~/integrations/linux-image';
import type { LinuxPackages, PackageFiles } from '~/integrations/linux-packages';
import { Channel, type ChannelEvents } from './channel';

export interface MachineOptions extends ChannelEvents {
	image: LinuxImage;
	/** The site's base path, e.g. "/". */
	base: string;
	memoryMB: number;
	cols: number;
	rows: number;
	/** Download progress of the boot files. */
	onLoad?: (loaded: number, total: number) => void;
	/** Bytes the machine writes to its terminal. */
	onOutput: (bytes: Uint8Array) => void;
	/** Packages for the guest's `apk`; null if this build has none. */
	packages: LinuxPackages | null;
	/** What the page is fetching for the guest, e.g. "python3-3.12.9-r0.apk"; undefined when done. */
	onFetch?: (label: string | undefined, received?: number, total?: number) => void;
	/** The guest asked to show its screen or terminal (`desktop` started). */
	onView?: (view: 'terminal' | 'screen') => void;
	/** v86's screen structure, for the guest's graphical display (`desktop`). */
	screen?: HTMLElement;
	/** A machine saved with `save()`, to resume instead of booting. */
	state?: ArrayBuffer;
}

/** The most the guest's `fetch` may download, as a share of the machine's memory. */
const FETCH_SHARE = 0.4;

/** The parts of a v86 virtio queue the file channel uses (v86 doesn't expose flow control). */
interface VirtQueue {
	is_configured(): boolean;
	has_request(): boolean;
	pop_request(): { length_writable: number; set_next_blob(data: Uint8Array): void };
	push_reply(request: unknown): void;
	flush_replies(): void;
}

interface Emulator {
	add_listener(event: string, listener: (value: never) => void): void;
	serial_send_bytes(serial: number, data: Uint8Array): void;
	save_state(): Promise<ArrayBuffer>;
	keyboard_set_enabled(enabled: boolean): void;
	mouse_set_enabled(enabled: boolean): void;
	lock_mouse(): void;
	destroy(): Promise<void>;
	v86?: { cpu?: { devices?: { virtio_console?: { virtio?: { queues?: VirtQueue[] } } } } };
}

async function fetchWithProgress(
	url: string,
	onChunk: (bytes: number, total: number) => void,
	limit = Infinity,
): Promise<ArrayBuffer> {
	const response = await fetch(url);
	if (!response.ok || !response.body)
		throw new Error(`Couldn't download ${url.split('/').pop()} (${response.status}).`);
	const total = Number(response.headers.get('content-length')) || 0;
	const tooBig = () =>
		new Error(`It's over ${Math.round(limit / 1024 / 1024)} MB, too big for this machine's memory.`);
	if (total > limit) throw tooBig();
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		size += value.length;
		if (size > limit) {
			void reader.cancel();
			throw tooBig();
		}
		onChunk(value.length, total);
	}
	const out = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out.buffer;
}

export class Machine {
	readonly channel: Channel;
	private emulator?: Emulator;
	private pumpTimer?: number;
	private stopped = false;
	private files?: Promise<PackageFiles>;

	private constructor(private options: MachineOptions) {
		this.channel = new Channel({
			...options,
			get: (token, kind, arg) => void this.get(token, kind, arg),
		});
	}

	static async start(options: MachineOptions): Promise<Machine> {
		const machine = new Machine(options);
		const { image } = options;
		const url = (name: string) => `${options.base}${image.path}${name}`;
		// A saved machine has the kernel and its files in its memory already.
		const files = [
			image.files.wasm,
			image.files.bios,
			image.files.vgaBios,
			...(options.state ? [] : [image.files.kernel, image.files.initrd]),
		];
		const total = files.reduce((sum, file) => sum + file.size, 0);
		let loaded = 0;
		options.onLoad?.(0, total);
		const [lib, wasm, bios, vgaBios, kernel, initrd] = await Promise.all([
			import('v86'),
			...files.map((file) =>
				fetchWithProgress(url(file.name), (bytes) => {
					loaded += bytes;
					options.onLoad?.(Math.min(loaded, total), total);
				}),
			),
		]);
		if (machine.stopped) return machine;

		const emulator = new lib.V86({
			wasm_fn: async (imports: WebAssembly.Imports) =>
				(await WebAssembly.instantiate(wasm as ArrayBuffer, imports)).instance.exports,
			bios: { buffer: bios as ArrayBuffer },
			vga_bios: { buffer: vgaBios as ArrayBuffer },
			...(options.state
				? { initial_state: { buffer: options.state } }
				: {
						bzimage: { buffer: kernel as ArrayBuffer },
						initrd: { buffer: initrd as ArrayBuffer },
					}),
			cmdline: `console=ttyS0 quiet tooli.size=${options.cols}x${options.rows}`,
			memory_size: options.memoryMB * 1024 * 1024,
			virtio_console: { type: 'none' },
			autostart: true,
			// The keyboard and mouse reach the guest only while its screen is shown (see showScreen).
			screen: options.screen ? { container: options.screen } : undefined,
			vga_memory_size: 16 * 1024 * 1024,
			disable_keyboard: !options.screen,
			disable_mouse: !options.screen,
			disable_speaker: true,
		}) as unknown as Emulator;
		machine.emulator = emulator;
		if (options.screen) {
			emulator.keyboard_set_enabled(false);
			emulator.mouse_set_enabled(false);
		}

		// Terminal output arrives a byte at a time; hand it over once per frame.
		let pending: number[] = [];
		emulator.add_listener('serial0-output-byte', (byte: number) => {
			if (pending.length === 0) {
				requestAnimationFrame(() => {
					const bytes = Uint8Array.from(pending);
					pending = [];
					options.onOutput(bytes);
				});
			}
			pending.push(byte);
		});
		emulator.add_listener('virtio-console1-output-bytes', (bytes: Uint8Array) =>
			machine.channel.receive(bytes),
		);
		if (options.state) {
			// The guest's agent said READY before it was saved. Its clock stopped meanwhile.
			machine.channel.markReady();
			machine.channel.setTime(Date.now() / 1000);
			machine.pump();
		}
		return machine;
	}

	/**
	 * The machine's whole state, to resume later with the `state` option. Waits for transfers
	 * on the file channel to finish first (up to a minute), so none is cut in half.
	 */
	async save(): Promise<ArrayBuffer> {
		const until = Date.now() + 60_000;
		while (!this.channel.idle) {
			if (this.stopped) throw new Error('The machine was turned off.');
			if (Date.now() > until) throw new Error('Files are still being copied; try again when they are done.');
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (!this.emulator) throw new Error('The machine was turned off.');
		return this.emulator.save_state();
	}

	/** Answers the guest's `get` (guest/get): fetches what it asked for and writes it in. */
	private async get(token: string, kind: string, arg: string): Promise<void> {
		const { packages, base, onFetch } = this.options;
		let error: string | undefined;
		try {
			if (kind === 'view') {
				this.options.onView?.(arg === 'screen' ? 'screen' : 'terminal');
			} else if (kind === 'url') {
				const [, url, path] = /^(\S+) (\/.*)$/.exec(arg) ?? [];
				if (!url || !path || !/^https?:\/\//.test(url)) throw new Error('fetch needs a URL and a file.');
				let received = 0;
				let data: ArrayBuffer;
				try {
					data = await fetchWithProgress(
						url,
						(bytes, total) => onFetch?.(url, (received += bytes), total),
						this.options.memoryMB * 1024 * 1024 * FETCH_SHARE,
					);
				} catch (cause) {
					throw cause instanceof TypeError
						? new Error(
								`Your browser couldn't read ${url}. Most sites don't let other pages read them (CORS); files on raw.githubusercontent.com and many APIs work.`,
							)
						: cause;
				}
				await this.putFile(path, [new Uint8Array(data)]);
			} else if (kind === 'apk-index' || kind === 'apk') {
				if (!packages) throw new Error('This copy of Tooli was built without Alpine packages.');
				const root = `${base}${packages.path}`;
				const names =
					kind === 'apk' ? [arg] : ['main', 'community'].map((repo) => `${repo}/x86/APKINDEX.tar.gz`);
				for (const name of names) {
					let path = name;
					if (kind === 'apk') {
						this.files ??= fetch(`${root}packages.json`).then((response) => {
							if (!response.ok) throw new Error(`Couldn't load the package list (${response.status}).`);
							return response.json() as Promise<PackageFiles>;
						});
						this.files.catch(() => (this.files = undefined));
						const file = (await this.files)[name];
						if (!file) {
							const package_ = name.replace(/-\d[^-]*-r\d+\.apk$/, '');
							throw new Error(
								`${package_} isn't one of the packages Tooli keeps for the sandbox; the page lists them under "Install software".`,
							);
						}
						path = `${file.repo}/x86/${name}`;
					}
					let received = 0;
					const data = await fetchWithProgress(`${root}${path}`, (bytes, total) =>
						onFetch?.(name.split('/').pop()!, (received += bytes), total),
					);
					await this.putFile(`/var/lib/tooli/repo/${path}`, [new Uint8Array(data)]);
				}
			} else {
				throw new Error(`Unknown request ${kind}.`);
			}
		} catch (cause) {
			error = (cause as Error).message;
		}
		onFetch?.(undefined);
		if (this.stopped) return;
		this.channel.answer(token, error).catch(() => {});
		this.pump();
	}

	/** Sends the keyboard and mouse to the guest's screen (true) or leave them to the terminal. */
	showScreen(shown: boolean): void {
		this.emulator?.keyboard_set_enabled(shown);
		this.emulator?.mouse_set_enabled(shown);
	}

	/** Captures the mouse for the guest's screen until Esc. */
	lockMouse(): void {
		this.emulator?.lock_mouse();
	}

	/** Keyboard input from the terminal. */
	type(data: string | Uint8Array): void {
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
		this.emulator?.serial_send_bytes(0, bytes);
	}

	/**
	 * Feeds queued channel bytes to the guest, only as fast as it hands v86 receive buffers
	 * (v86 drops input that arrives with none). Uses v86 internals, so v86 is pinned.
	 */
	pump(): void {
		if (this.pumpTimer !== undefined || this.stopped) return;
		const step = () => {
			this.pumpTimer = undefined;
			if (this.stopped || !this.channel.busy) return;
			const queue = this.emulator?.v86?.cpu?.devices?.virtio_console?.virtio?.queues?.[4];
			let sent = false;
			if (queue?.is_configured()) {
				while (this.channel.busy && queue.has_request()) {
					const request = queue.pop_request();
					request.set_next_blob(this.channel.pull(request.length_writable)!);
					queue.push_reply(request);
					sent = true;
				}
				if (sent) queue.flush_replies();
			}
			if (this.channel.busy) this.pumpTimer = window.setTimeout(step, sent ? 0 : 4);
		};
		this.pumpTimer = window.setTimeout(step, 0);
	}

	/**
	 * Sends a file into the machine; resolves once it is written. Waits for the guest's agent,
	 * which puts the channel in raw mode first (before that the terminal layer would alter bytes).
	 */
	async putFile(
		path: string,
		data: Uint8Array[],
		mode = '644',
		onProgress?: (sent: number, total: number) => void,
	) {
		await this.channel.ready;
		const done = this.channel.request('FILE', mode, path, data, onProgress);
		this.pump();
		await done;
	}

	/** Replaces a folder with a tar's contents. */
	async untar(path: string, data: Uint8Array[], onProgress?: (sent: number, total: number) => void) {
		await this.channel.ready;
		const done = this.channel.request('UNTAR', '-', path, data, onProgress);
		this.pump();
		await done;
	}

	resize(cols: number, rows: number): void {
		void this.channel.ready.then(() => {
			if (this.stopped) return;
			this.channel.resize(cols, rows);
			this.pump();
		});
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.pumpTimer);
		this.channel.close('The machine was turned off.');
		await this.emulator?.destroy();
		this.emulator = undefined;
	}
}
