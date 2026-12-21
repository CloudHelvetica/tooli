import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseExecutable, type ReadAt } from './executable';
import {
	applyPatches,
	asciiChar,
	describeEntropy,
	entropy,
	findStrings,
	formatOffset,
	formatSelection,
	indexOfBytes,
	inspect,
	lastIndexOfBytes,
	parseOffset,
	parsePattern,
	patchedParts,
} from './logic';

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new TextEncoder().encode(text);
const reader =
	(data: Uint8Array): ReadAt =>
	async (offset, length) =>
		data.subarray(offset, offset + length);

describe('inspect', () => {
	const value = (list: { label: string; value: string }[], label: string) =>
		list.find((item) => item.label === label)?.value;

	it('reads integers in both byte orders', () => {
		const data = bytes(0x01, 0x02, 0x03, 0x04, 0xff, 0xff, 0xff, 0xff);
		const little = inspect(data, true);
		expect(value(little, 'Unsigned 16-bit')).toBe('513');
		expect(value(little, 'Unsigned 32-bit')).toBe('67305985');
		expect(value(little, 'Signed 64-bit')).toBe('-4227661311');
		const big = inspect(data, false);
		expect(value(big, 'Unsigned 16-bit')).toBe('258');
		expect(value(big, 'Unsigned 32-bit')).toBe('16909060');
		expect(value(big, 'Binary')).toBe('00000001');
	});

	it('reads floats, dates and characters', () => {
		const float = new Uint8Array(8);
		new DataView(float.buffer).setFloat64(0, 1.5, true);
		expect(value(inspect(float, true), 'Float 64-bit')).toBe('1.5');
		const date = new Uint8Array(4);
		new DataView(date.buffer).setUint32(0, 1700000000, true);
		expect(value(inspect(date, true), 'Unix time (32-bit)')).toBe('2023-11-14 22:13:20 UTC');
		expect(value(inspect(ascii('é'), true), 'UTF-8 character')).toBe('é U+00E9');
		expect(value(inspect(bytes(0x0a), true), 'UTF-8 character')).toBe('U+000A');
		expect(value(inspect(bytes(0xe5, 0x8e, 0x26), true), 'LEB128 (unsigned)')).toBe('624485');
	});

	it('shows only what fits', () => {
		expect(inspect(bytes(), true)).toEqual([]);
		expect(inspect(bytes(0xff), true).map((i) => i.label)).toEqual([
			'Binary',
			'Unsigned 8-bit',
			'Signed 8-bit',
		]);
	});
});

describe('offsets and patterns', () => {
	it('parses offsets people type', () => {
		expect(parseOffset('0x1F40')).toBe(8000);
		expect(parseOffset('1f40h')).toBe(8000);
		expect(parseOffset('8,000')).toBe(8000);
		expect(parseOffset('ff')).toBe(255);
		expect(() => parseOffset('here')).toThrow(/offset/);
	});

	it('parses search patterns', () => {
		expect([...parsePattern('DE AD be ef', 'hex')]).toEqual([0xde, 0xad, 0xbe, 0xef]);
		expect([...parsePattern('0xCA, 0xFE', 'hex')]).toEqual([0xca, 0xfe]);
		expect([...parsePattern('héllo', 'text')]).toEqual([...ascii('héllo')]);
		expect(() => parsePattern('abc', 'hex')).toThrow(/pairs/);
		expect(() => parsePattern('hello', 'hex')).toThrow(/Text/);
		expect(() => parsePattern('', 'text')).toThrow();
	});

	it('finds bytes forwards and backwards', () => {
		const hay = ascii('abc Needle abc needle abc');
		expect(indexOfBytes(hay, ascii('needle'))).toBe(15);
		expect(indexOfBytes(hay, ascii('needle'), 0, true)).toBe(4);
		expect(indexOfBytes(hay, ascii('abc'), 1)).toBe(11);
		expect(indexOfBytes(hay, ascii('zzz'))).toBe(-1);
		expect(lastIndexOfBytes(hay, ascii('abc'), hay.length)).toBe(22);
		expect(lastIndexOfBytes(hay, ascii('abc'), 22)).toBe(11);
		expect(lastIndexOfBytes(hay, ascii('NEEDLE'), hay.length, true)).toBe(15);
	});
});

describe('entropy and strings', () => {
	it('measures randomness', () => {
		expect(entropy(new Uint8Array(1000))).toBe(0);
		expect(entropy(Uint8Array.from({ length: 256 }, (_, i) => i))).toBe(8);
		expect(entropy(ascii('aaaabbbb'))).toBe(1);
		expect(describeEntropy(7.9)).toMatch(/compressed/);
		expect(describeEntropy(4.5)).toMatch(/text/);
	});

	it('pulls out ASCII and UTF-16 strings with their offsets', () => {
		const wide = Uint8Array.from([...'Windows'].flatMap((c) => [c.charCodeAt(0), 0]));
		const data = new Uint8Array([1, 2, ...ascii('hello world'), 0, 3, ...ascii('abc'), 0, 9, ...wide, 0xff]);
		expect(findStrings(data, 5, 100)).toEqual([
			{ offset: 102, text: 'hello world', encoding: 'ASCII' },
			{ offset: 120, text: 'Windows', encoding: 'UTF-16' },
		]);
	});
});

describe('edits', () => {
	it('applies edits to the range being read', () => {
		const patches = new Map([
			[5, 0xaa],
			[99, 0xbb],
		]);
		const original = bytes(1, 2, 3, 4);
		expect([...applyPatches(original, 4, patches)]).toEqual([1, 0xaa, 3, 4]);
		expect([...original]).toEqual([1, 2, 3, 4]);
		expect(applyPatches(original, 10, patches)).toBe(original);
	});

	it('splits the edited file into original ranges and changed runs', () => {
		const patches = new Map([
			[2, 0xaa],
			[3, 0xbb],
			[7, 0xcc],
		]);
		expect(patchedParts(8, patches)).toEqual([[0, 2], bytes(0xaa, 0xbb), [4, 7], bytes(0xcc)]);
		expect(patchedParts(4, new Map())).toEqual([[0, 4]]);
	});
});

describe('formatting', () => {
	it('formats offsets, characters and selections', () => {
		expect(formatOffset(255, 1000)).toBe('000000FF');
		expect(formatOffset(255, 2 ** 33)).toBe('0000000000FF');
		expect(asciiChar(0x41)).toBe('A');
		expect(asciiChar(0)).toBe('·');
		const data = bytes(0xde, 0xad, 0x41);
		expect(formatSelection(data, 'hex')).toBe('DE AD 41');
		expect(formatSelection(data, 'c')).toBe('0xDE, 0xAD, 0x41');
		expect(formatSelection(data, 'base64')).toBe('3q1B');
	});
});

describe('parseExecutable', () => {
	it('reads a real Linux program', async () => {
		const data = new Uint8Array(
			readFileSync(new URL('../../../public/samples/sample-program.elf', import.meta.url)),
		);
		const exe = (await parseExecutable(reader(data), data.length))!;
		const summary = Object.fromEntries(exe.summary);
		expect(exe.format).toBe('ELF');
		expect(summary.Format).toBe('ELF, 64-bit, little-endian');
		expect(summary.Kind).toBe('Position-independent executable');
		expect(summary.Processor).toBe('x86-64');
		expect(summary.Linking).toBe('Dynamic, loader /lib64/ld-linux-x86-64.so.2');
		expect(summary.Symbols).toBe('Stripped');
		expect(summary['Build ID']).toMatch(/^[0-9a-f]{40}$/);
		expect(exe.libraries).toEqual(['libc.so.6']);
		expect(Object.fromEntries(exe.checks.map((c) => [c.name, c.on]))).toEqual({
			'Position independent (PIE)': true,
			'Non-executable stack (NX)': true,
			'Read-only relocations (RELRO)': true,
			'Stack protector': true,
		});
		expect(exe.checks.find((c) => c.name.includes('RELRO'))!.detail).toMatch(/^Full/);
		const text = exe.regions.find((r) => r.name === '.text')!;
		expect(text.size).toBeGreaterThan(0);
		expect(text.detail).toMatch(/code/);
		expect(exe.regions.some((r) => r.name === 'Segment GNU_RELRO')).toBe(true);
		expect(exe.warnings).toEqual([]);
	});

	it('reads a Windows program', async () => {
		const data = new Uint8Array(0x600);
		const v = new DataView(data.buffer);
		data.set(ascii('MZ'));
		v.setUint32(0x3c, 0x80, true);
		const pe = 0x80;
		data.set(ascii('PE'), pe);
		v.setUint16(pe + 4, 0x8664, true);
		v.setUint16(pe + 6, 2, true);
		v.setUint32(pe + 8, 1700000000, true);
		v.setUint16(pe + 20, 240, true);
		v.setUint16(pe + 22, 0x22, true);
		const opt = pe + 24;
		v.setUint16(opt, 0x20b, true);
		v.setUint32(opt + 16, 0x1000, true);
		v.setBigUint64(opt + 24, 0x140000000n, true);
		v.setUint16(opt + 68, 3, true);
		v.setUint16(opt + 70, 0x8160, true);
		v.setUint32(opt + 108, 16, true);
		v.setUint32(opt + 112 + 8, 0x2000, true); // import directory
		v.setUint32(opt + 112 + 12, 40, true);
		const section = (index: number, name: string, rva: number, raw: number, flags: number) => {
			const at = opt + 240 + index * 40;
			data.set(ascii(name), at);
			v.setUint32(at + 8, 0x200, true);
			v.setUint32(at + 12, rva, true);
			v.setUint32(at + 16, 0x200, true);
			v.setUint32(at + 20, raw, true);
			v.setUint32(at + 36, flags, true);
		};
		section(0, '.text', 0x1000, 0x200, 0x60000020);
		section(1, '.idata', 0x2000, 0x400, 0xc0000040);
		// Two import descriptors, then the terminator.
		v.setUint32(0x400 + 12, 0x2100, true);
		v.setUint32(0x400 + 16, 0x2080, true);
		v.setUint32(0x400 + 20 + 12, 0x2110, true);
		v.setUint32(0x400 + 20 + 16, 0x2088, true);
		data.set(ascii('KERNEL32.dll\0'), 0x500);
		data.set(ascii('USER32.dll\0'), 0x510);
		const exe = (await parseExecutable(reader(data), data.length))!;
		const summary = Object.fromEntries(exe.summary);
		expect(exe.format).toBe('PE');
		expect(summary.Format).toBe('PE (Windows), 64-bit');
		expect(summary.Kind).toBe('Program (EXE)');
		expect(summary.Processor).toBe('x86-64');
		expect(summary['Runs as']).toBe('Windows console');
		expect(summary['Entry point']).toBe('0x140001000');
		expect(summary['Build time']).toMatch(/^2023-11-14 22:13:20 UTC/);
		expect(exe.libraries).toEqual(['KERNEL32.dll', 'USER32.dll']);
		expect(exe.regions.slice(0, 2).map((r) => [r.name, r.offset, r.size])).toEqual([
			['.text', 0x200, 0x200],
			['.idata', 0x400, 0x200],
		]);
		expect(exe.regions[0]!.detail).toBe('address 0x140001000 · 512 bytes in memory · r-x · code');
		expect(Object.fromEntries(exe.checks.map((c) => [c.name, c.on]))).toEqual({
			'Address randomisation (ASLR)': true,
			'Data execution prevention (NX)': true,
			'Control flow guard': false,
			'Code signature': false,
		});
	});

	function machO(): Uint8Array {
		const data = new Uint8Array(0x400);
		const v = new DataView(data.buffer);
		v.setUint32(0, 0xfeedfacf, true);
		v.setUint32(4, 0x0100000c, true);
		v.setUint32(12, 2, true);
		v.setUint32(16, 4, true);
		v.setUint32(24, 0x200000, true);
		let at = 32;
		// LC_SEGMENT_64 __TEXT with one section.
		v.setUint32(at, 0x19, true);
		v.setUint32(at + 4, 72 + 80, true);
		data.set(ascii('__TEXT'), at + 8);
		v.setBigUint64(at + 24, 0x100000000n, true);
		v.setBigUint64(at + 40, 0n, true);
		v.setBigUint64(at + 48, 0x300n, true);
		v.setUint32(at + 60, 5, true);
		v.setUint32(at + 64, 1, true);
		data.set(ascii('__text'), at + 72);
		data.set(ascii('__TEXT'), at + 72 + 16);
		v.setBigUint64(at + 72 + 32, 0x100000200n, true);
		v.setBigUint64(at + 72 + 40, 0x80n, true);
		v.setUint32(at + 72 + 48, 0x200, true);
		at += 152;
		// LC_LOAD_DYLIB
		const lib = '/usr/lib/libSystem.B.dylib';
		v.setUint32(at, 0xc, true);
		v.setUint32(at + 4, 56, true);
		v.setUint32(at + 8, 24, true);
		data.set(ascii(lib), at + 24);
		at += 56;
		// LC_BUILD_VERSION: macOS 13.0, SDK 14.2
		v.setUint32(at, 0x32, true);
		v.setUint32(at + 4, 24, true);
		v.setUint32(at + 8, 1, true);
		v.setUint32(at + 12, 0x000d0000, true);
		v.setUint32(at + 16, 0x000e0200, true);
		at += 24;
		// LC_CODE_SIGNATURE
		v.setUint32(at, 0x1d, true);
		v.setUint32(at + 4, 16, true);
		v.setUint32(at + 8, 0x300, true);
		v.setUint32(at + 12, 0x100, true);
		at += 16;
		v.setUint32(20, at - 32, true);
		return data;
	}

	it('reads a macOS program', async () => {
		const data = machO();
		const exe = (await parseExecutable(reader(data), data.length))!;
		const summary = Object.fromEntries(exe.summary);
		expect(exe.format).toBe('Mach-O');
		expect(summary.Kind).toBe('Program');
		expect(summary.Processor).toBe('ARM64 (Apple silicon)');
		expect(summary['Built for']).toBe('macOS 13.0 or later (SDK 14.2)');
		expect(exe.libraries).toEqual(['/usr/lib/libSystem.B.dylib']);
		expect(exe.regions.map((r) => [r.name, r.offset, r.size])).toEqual([
			['__TEXT', 0, 0x300],
			['__TEXT,__text', 0x200, 0x80],
			['Code signature', 0x300, 0x100],
		]);
		expect(Object.fromEntries(exe.checks.map((c) => [c.name, c.on]))).toEqual({
			'Position independent (PIE)': true,
			'Code signature': true,
		});
	});

	it('reads a universal binary and offsets its regions', async () => {
		const slice = machO();
		const data = new Uint8Array(0x1000 + slice.length);
		const v = new DataView(data.buffer);
		v.setUint32(0, 0xcafebabe);
		v.setUint32(4, 1);
		v.setUint32(8, 0x0100000c);
		v.setUint32(16, 0x1000);
		v.setUint32(20, slice.length);
		data.set(slice, 0x1000);
		const exe = (await parseExecutable(reader(data), data.length))!;
		expect(Object.fromEntries(exe.summary).Format).toBe('Mach-O universal binary with 1 slice');
		expect(exe.regions[0]).toMatchObject({ name: 'Slice: ARM64 (Apple silicon)', offset: 0x1000 });
		expect(exe.regions.find((r) => r.name === '__TEXT,__text')!.offset).toBe(0x1200);
	});

	it('leaves other files alone', async () => {
		const javaClass = bytes(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52, ...new Array(40).fill(0));
		expect(await parseExecutable(reader(javaClass), javaClass.length)).toBeUndefined();
		const text = ascii('MZ is how this text file happens to start, but it is no program at all. Nope.');
		expect(await parseExecutable(reader(text), text.length)).toBeUndefined();
		const png = bytes(0x89, 0x50, 0x4e, 0x47, ...new Array(60).fill(1));
		expect(await parseExecutable(reader(png), png.length)).toBeUndefined();
	});
});
