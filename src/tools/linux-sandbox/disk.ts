/**
 * Boots another operating system from a disk image (an .iso, or a hard or floppy disk image) on
 * the same emulated PC, with a graphical screen, keyboard and mouse instead of the Alpine
 * sandbox's terminal and file channel. Browser only.
 */
import type { LinuxImage } from '~/integrations/linux-image';

export type Drive = 'cdrom' | 'hda' | 'fda';

/** Floppy disk images are at most 2.88 MB. */
const FLOPPY_MAX = 2_949_120;

export class DiskError extends Error {}

/** Which drive a disk image goes in, from its name and size. */
export function driveFor(name: string, size: number): Drive {
	const lower = name.toLowerCase();
	if (/\.(vmdk|vdi|vhdx?|qcow2?|dmg|ova)$/.test(lower)) {
		throw new DiskError(
			'This is a virtual machine disk in another format. Convert it to a raw image first, e.g. qemu-img convert -O raw disk.vmdk disk.img',
		);
	}
	if (/\.(zip|gz|xz|bz2|zst|7z)$/.test(lower)) {
		throw new DiskError('This image is compressed. Unpack it first, then boot the .iso or .img inside.');
	}
	if (lower.endsWith('.iso')) return 'cdrom';
	if (size <= FLOPPY_MAX && /\.(img|ima|flp|vfd)$/.test(lower)) return 'fda';
	return 'hda';
}

export interface DiskSource {
	name: string;
	/** A file the person chose, read as the guest needs it, or the bytes of a downloaded one. */
	data: File | ArrayBuffer;
}

export interface DiskOptions {
	image: LinuxImage;
	base: string;
	memoryMB: number;
	disk: DiskSource;
	/** The element with v86's screen structure: a text-mode div and a canvas. */
	screen: HTMLElement;
}

interface Emulator {
	keyboard_send_scancodes(codes: number[]): void;
	lock_mouse(): void;
	restart(): void;
	destroy(): Promise<void>;
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Couldn't download ${url.split('/').pop()} (${response.status}).`);
	return response.arrayBuffer();
}

export class DiskMachine {
	private stopped = false;

	private constructor(private emulator: Emulator) {}

	static async start(options: DiskOptions): Promise<DiskMachine> {
		const { image, disk } = options;
		const size = disk.data instanceof ArrayBuffer ? disk.data.byteLength : disk.data.size;
		const drive = driveFor(disk.name, size);
		const url = (name: string) => `${options.base}${image.path}${name}`;
		const [lib, wasm, bios, vgaBios] = await Promise.all([
			import('v86'),
			fetchBuffer(url(image.files.wasm.name)),
			fetchBuffer(url(image.files.bios.name)),
			fetchBuffer(url(image.files.vgaBios.name)),
		]);
		// v86 reads a chosen file as the guest needs it (whole only if small), not all up front.
		const media =
			disk.data instanceof ArrayBuffer
				? { buffer: disk.data }
				: ({ buffer: disk.data } as unknown as { buffer: ArrayBuffer });
		const emulator = new lib.V86({
			wasm_fn: async (imports: WebAssembly.Imports) =>
				(await WebAssembly.instantiate(wasm, imports)).instance.exports,
			bios: { buffer: bios },
			vga_bios: { buffer: vgaBios },
			[drive]: media,
			memory_size: options.memoryMB * 1024 * 1024,
			vga_memory_size: 16 * 1024 * 1024,
			screen: { container: options.screen },
			acpi: false,
			autostart: true,
			disable_speaker: true,
		}) as unknown as Emulator;
		return new DiskMachine(emulator);
	}

	/** Sends Ctrl+Alt+Delete (which a browser won't pass through from the keyboard). */
	ctrlAltDelete(): void {
		// Make codes for Ctrl, Alt, Delete (extended), then their break codes.
		this.emulator.keyboard_send_scancodes([0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]);
	}

	/** Captures the mouse for the guest until Esc. */
	lockMouse(): void {
		if (!this.stopped) this.emulator.lock_mouse();
	}

	restart(): void {
		if (!this.stopped) this.emulator.restart();
	}

	async stop(): Promise<void> {
		this.stopped = true;
		await this.emulator.destroy();
	}
}
