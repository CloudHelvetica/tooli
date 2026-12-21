/**
 * Reads the headers of executables (ELF for Linux, PE for Windows, Mach-O for macOS and iOS):
 * what they are built for, the regions they are made of, the libraries they load and which
 * hardening features are switched on. Pure; reads only the ranges it needs through `ReadAt`.
 */

export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

export interface Region {
	name: string;
	/** Position in the file. A size of 0 means the region takes no space in the file. */
	offset: number;
	size: number;
	detail: string;
}

export interface Check {
	name: string;
	/** true = on, false = off, null = can't tell. */
	on: boolean | null;
	detail: string;
}

export interface Executable {
	format: 'ELF' | 'PE' | 'Mach-O';
	summary: [string, string][];
	regions: Region[];
	libraries: string[];
	checks: Check[];
	warnings: string[];
}

const latin1 = new TextDecoder('latin1');
const hex = (value: number, width = 0) => `0x${value.toString(16).padStart(width, '0')}`;

function cString(bytes: Uint8Array, offset = 0, max = bytes.length - offset): string {
	const slice = bytes.subarray(offset, Math.min(bytes.length, offset + max));
	const nul = slice.indexOf(0);
	return latin1.decode(nul < 0 ? slice : slice.subarray(0, nul));
}

class View {
	private readonly view: DataView;
	constructor(
		readonly bytes: Uint8Array,
		readonly little: boolean,
	) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}
	get length(): number {
		return this.bytes.length;
	}
	has(offset: number, length: number): boolean {
		return offset >= 0 && offset + length <= this.bytes.length;
	}
	u8(offset: number): number {
		return this.has(offset, 1) ? this.view.getUint8(offset) : 0;
	}
	u16(offset: number): number {
		return this.has(offset, 2) ? this.view.getUint16(offset, this.little) : 0;
	}
	u32(offset: number): number {
		return this.has(offset, 4) ? this.view.getUint32(offset, this.little) : 0;
	}
	u64(offset: number): number {
		return this.has(offset, 8) ? Number(this.view.getBigUint64(offset, this.little)) : 0;
	}
	/** A 32- or 64-bit field, as the file's word size dictates. */
	word(offset: number, wide: boolean): number {
		return wide ? this.u64(offset) : this.u32(offset);
	}
	text(offset: number, max: number): string {
		return cString(this.bytes, offset, max);
	}
}

// ---- ELF --------------------------------------------------------------------------------------

const ELF_MACHINES: Record<number, string> = {
	2: 'SPARC',
	3: 'x86 (32-bit)',
	8: 'MIPS',
	20: 'PowerPC',
	21: 'PowerPC 64',
	22: 'IBM S/390',
	40: 'ARM (32-bit)',
	42: 'SuperH',
	62: 'x86-64',
	183: 'ARM64 (AArch64)',
	243: 'RISC-V',
	247: 'eBPF',
	258: 'LoongArch',
};
const ELF_TYPES: Record<number, string> = {
	1: 'Object file (not yet linked)',
	2: 'Executable (fixed address)',
	3: 'Shared library or position-independent executable',
	4: 'Core dump',
};
const ELF_OS: Record<number, string> = {
	0: 'System V / Linux',
	3: 'Linux',
	6: 'Solaris',
	9: 'FreeBSD',
	12: 'OpenBSD',
};
const PT: Record<number, string> = {
	1: 'LOAD',
	2: 'DYNAMIC',
	3: 'INTERP',
	4: 'NOTE',
	6: 'PHDR',
	7: 'TLS',
	0x6474e550: 'GNU_EH_FRAME',
	0x6474e551: 'GNU_STACK',
	0x6474e552: 'GNU_RELRO',
	0x6474e553: 'GNU_PROPERTY',
};

async function parseElf(read: ReadAt, size: number, head: Uint8Array): Promise<Executable> {
	const wide = head[4] === 2;
	const little = head[5] !== 2;
	const h = new View(head, little);
	const warnings: string[] = [];
	const type = h.u16(16);
	const machine = h.u16(18);
	const entry = h.word(24, wide);
	const phoff = h.word(wide ? 32 : 28, wide);
	const shoff = h.word(wide ? 40 : 32, wide);
	const base = wide ? 54 : 42;
	const phentsize = h.u16(base);
	const phnum = h.u16(base + 2);
	const shentsize = h.u16(base + 4);
	const shnum = h.u16(base + 6);
	const shstrndx = h.u16(base + 8);

	const inFile = (offset: number, length: number) => offset >= 0 && length >= 0 && offset + length <= size;
	const table = async (offset: number, entSize: number, count: number, what: string) => {
		if (!count || !offset) return undefined;
		if (entSize < (wide ? 56 : 32) || !inFile(offset, entSize * count)) {
			warnings.push(`The ${what} table points outside the file, so it is left out.`);
			return undefined;
		}
		return new View(await read(offset, entSize * Math.min(count, 4096)), little);
	};

	// Program headers: what the loader maps.
	const segments: {
		type: number;
		flags: number;
		offset: number;
		filesz: number;
		memsz: number;
		vaddr: number;
	}[] = [];
	const ph = await table(phoff, phentsize, phnum, 'program header');
	for (let i = 0; ph && i < Math.min(phnum, 4096); i++) {
		const at = i * phentsize;
		segments.push(
			wide
				? {
						type: ph.u32(at),
						flags: ph.u32(at + 4),
						offset: ph.u64(at + 8),
						vaddr: ph.u64(at + 16),
						filesz: ph.u64(at + 32),
						memsz: ph.u64(at + 40),
					}
				: {
						type: ph.u32(at),
						offset: ph.u32(at + 4),
						vaddr: ph.u32(at + 8),
						filesz: ph.u32(at + 16),
						memsz: ph.u32(at + 20),
						flags: ph.u32(at + 24),
					},
		);
	}

	// Section headers: what the linker and debuggers see.
	interface Section {
		name: string;
		nameOffset: number;
		type: number;
		flags: number;
		addr: number;
		offset: number;
		size: number;
		link: number;
	}
	const sections: Section[] = [];
	const sh = await table(shoff, shentsize, shnum, 'section header');
	for (let i = 0; sh && i < Math.min(shnum, 4096); i++) {
		const at = i * shentsize;
		sections.push({
			name: '',
			nameOffset: sh.u32(at),
			type: sh.u32(at + 4),
			flags: sh.word(at + 8, wide),
			addr: sh.word(at + (wide ? 16 : 12), wide),
			offset: sh.word(at + (wide ? 24 : 16), wide),
			size: sh.word(at + (wide ? 32 : 20), wide),
			link: sh.u32(at + (wide ? 40 : 24)),
		});
	}
	const data = async (s: Section | undefined, max = 4 * 1024 * 1024) =>
		s && s.type !== 8 && inFile(s.offset, s.size) ? read(s.offset, Math.min(s.size, max)) : undefined;
	const names = await data(sections[shstrndx]);
	if (names) for (const s of sections) s.name = cString(names, s.nameOffset, 256);

	const interpSegment = segments.find((s) => s.type === 3);
	const interpreter =
		interpSegment && inFile(interpSegment.offset, interpSegment.filesz)
			? cString(await read(interpSegment.offset, Math.min(interpSegment.filesz, 512)))
			: '';

	// The dynamic section: libraries and binding flags.
	const libraries: string[] = [];
	let bindNow = false;
	let pieFlag = false;
	let soname = '';
	let runpath = '';
	const dynamicSection = sections.find((s) => s.type === 6);
	const dynamic = await data(dynamicSection);
	const dynstr = await data(dynamicSection ? sections[dynamicSection.link] : undefined);
	if (dynamic && dynstr) {
		const d = new View(dynamic, little);
		const step = wide ? 16 : 8;
		for (let at = 0; at + step <= d.length; at += step) {
			const tag = d.word(at, wide);
			const value = d.word(at + step / 2, wide);
			if (tag === 0) break;
			if (tag === 1) libraries.push(cString(dynstr, value, 512));
			else if (tag === 14) soname = cString(dynstr, value, 512);
			else if (tag === 15 || tag === 29) runpath = cString(dynstr, value, 1024);
			else if (tag === 24) bindNow = true;
			else if (tag === 30 && value & 8) bindNow = true;
			else if (tag === 0x6ffffffb) {
				if (value & 1) bindNow = true;
				if (value & 0x08000000) pieFlag = true;
			}
		}
	}

	let buildId = '';
	const note = await data(
		sections.find((s) => s.name === '.note.gnu.build-id'),
		256,
	);
	if (note && note.length >= 16) {
		const n = new View(note, little);
		const start = 12 + Math.ceil(n.u32(0) / 4) * 4;
		buildId = [...note.subarray(start, start + n.u32(4))]
			.map((b) => b.toString(16).padStart(2, '0'))
			.join('');
	}

	const dynamicallyLinked = segments.some((s) => s.type === 2);
	const stack = segments.find((s) => s.type === 0x6474e551);
	const relro = segments.some((s) => s.type === 0x6474e552);
	const pie = type === 3 && (!!interpreter || pieFlag);
	const canary = dynstr ? latin1.decode(dynstr).includes('__stack_chk_fail') : null;
	const checks: Check[] =
		type === 2 || type === 3
			? [
					{
						name: 'Position independent (PIE)',
						on: type === 3 ? (pie ? true : soname || !interpreter ? null : false) : false,
						detail:
							type === 2
								? 'Loads at a fixed address, so address randomisation (ASLR) can’t move it.'
								: pie
									? 'Can load at a random address.'
									: 'A shared library: always position independent.',
					},
					{
						name: 'Non-executable stack (NX)',
						on: stack ? !(stack.flags & 1) : null,
						detail: stack
							? stack.flags & 1
								? 'The stack is marked executable.'
								: 'Data on the stack can’t be run as code.'
							: 'No GNU_STACK header, so the system default applies.',
					},
					{
						name: 'Read-only relocations (RELRO)',
						on: relro ? true : dynamicallyLinked ? false : null,
						detail: relro
							? bindNow
								? 'Full: symbols are bound at start-up and the table is then locked.'
								: 'Partial: the lazy-binding table stays writable.'
							: 'Not used.',
					},
					{
						name: 'Stack protector',
						on: canary,
						detail:
							canary === null
								? 'Can’t tell without a dynamic symbol table.'
								: canary
									? 'Uses stack canaries (__stack_chk_fail).'
									: 'No reference to __stack_chk_fail.',
					},
				]
			: [];

	const flagText = (flags: number) =>
		`${flags & 4 ? 'r' : '-'}${flags & 2 ? 'w' : '-'}${flags & 1 ? 'x' : '-'}`;
	const regions: Region[] = [
		...sections
			.filter((s) => s.type !== 0)
			.map((s) => ({
				name: s.name || '(unnamed section)',
				offset: s.offset,
				size: s.type === 8 ? 0 : s.size,
				detail: [
					s.type === 8 ? `${s.size.toLocaleString()} bytes, zero-filled at load` : '',
					s.addr ? `address ${hex(s.addr)}` : '',
					`${s.flags & 2 ? 'loaded' : 'not loaded'}${s.flags & 1 ? ', writable' : ''}${s.flags & 4 ? ', code' : ''}`,
				]
					.filter(Boolean)
					.join(' · '),
			})),
		...segments.map((s) => ({
			name: `Segment ${PT[s.type] ?? hex(s.type)}`,
			offset: s.offset,
			size: s.filesz,
			detail: `${flagText(s.flags)} · address ${hex(s.vaddr)} · ${s.memsz.toLocaleString()} bytes in memory`,
		})),
	];

	const summary: [string, string][] = [
		['Format', `ELF, ${wide ? '64' : '32'}-bit, ${little ? 'little' : 'big'}-endian`],
		['Kind', pie ? 'Position-independent executable' : (ELF_TYPES[type] ?? `Type ${type}`)],
		['Processor', ELF_MACHINES[machine] ?? `Machine ${machine}`],
		['System', ELF_OS[head[7]!] ?? `OS ABI ${head[7]}`],
		['Entry point', entry ? hex(entry) : ''],
		[
			'Linking',
			dynamicallyLinked
				? `Dynamic${interpreter ? `, loader ${interpreter}` : ''}`
				: type === 1
					? ''
					: 'Static',
		],
		['Library name', soname],
		['Library search path', runpath],
		[
			'Symbols',
			sections.length ? (sections.some((s) => s.type === 2) ? 'Present (not stripped)' : 'Stripped') : '',
		],
		['Debug info', sections.some((s) => s.name.startsWith('.debug_')) ? 'Included (DWARF)' : ''],
		['Build ID', buildId],
	];
	return {
		format: 'ELF',
		summary: summary.filter(([, v]) => v),
		regions,
		libraries,
		checks,
		warnings,
	};
}

// ---- PE (Windows) -----------------------------------------------------------------------------

const PE_MACHINES: Record<number, string> = {
	0x14c: 'x86 (32-bit)',
	0x8664: 'x86-64',
	0xaa64: 'ARM64',
	0x1c0: 'ARM',
	0x1c4: 'ARM (Thumb-2)',
	0x200: 'Itanium',
	0xebc: 'EFI byte code',
	0x5064: 'RISC-V 64',
};
const PE_SUBSYSTEMS: Record<number, string> = {
	1: 'Native (driver)',
	2: 'Windows desktop (GUI)',
	3: 'Windows console',
	7: 'POSIX console',
	9: 'Windows CE',
	10: 'EFI application',
	11: 'EFI boot service driver',
	12: 'EFI runtime driver',
	14: 'Xbox',
	16: 'Windows boot application',
};

async function parsePe(read: ReadAt, size: number, head: Uint8Array): Promise<Executable | undefined> {
	const dos = new View(head, true);
	const peOffset = dos.u32(0x3c);
	if (!peOffset || peOffset + 24 > size) return undefined;
	const h = new View(await read(peOffset, Math.min(size - peOffset, 4096)), true);
	if (h.u32(0) !== 0x00004550) return undefined;
	const warnings: string[] = [];
	const machine = h.u16(4);
	const sectionCount = h.u16(6);
	const timestamp = h.u32(8);
	const optionalSize = h.u16(20);
	const characteristics = h.u16(22);
	const opt = 24;
	const magic = h.u16(opt);
	const plus = magic === 0x20b;
	if (optionalSize && magic !== 0x10b && !plus) warnings.push(`Unusual optional header type ${hex(magic)}.`);
	const entry = h.u32(opt + 16);
	const imageBase = plus ? h.u64(opt + 24) : h.u32(opt + 28);
	const subsystem = h.u16(opt + 68);
	const dll = h.u16(opt + 70);
	const dirCount = Math.min(h.u32(opt + (plus ? 108 : 92)), 16);
	const dirs = opt + (plus ? 112 : 96);
	const dir = (index: number) =>
		optionalSize && index < dirCount
			? { rva: h.u32(dirs + index * 8), size: h.u32(dirs + index * 8 + 4) }
			: { rva: 0, size: 0 };

	const sectionTable = opt + optionalSize;
	const sections = Array.from({ length: Math.min(sectionCount, 96) }, (_, i) => {
		const at = sectionTable + i * 40;
		return {
			name: h.text(at, 8),
			virtualSize: h.u32(at + 8),
			rva: h.u32(at + 12),
			rawSize: h.u32(at + 16),
			raw: h.u32(at + 20),
			flags: h.u32(at + 36),
		};
	}).filter((_, i) => h.has(sectionTable + i * 40, 40));
	const toOffset = (rva: number): number | undefined => {
		const s = sections.find((s) => rva >= s.rva && rva < s.rva + Math.max(s.virtualSize, s.rawSize));
		if (!s) return rva < (sections[0]?.rva ?? 0) ? rva : undefined;
		const offset = s.raw + (rva - s.rva);
		return offset < size ? offset : undefined;
	};

	const libraries: string[] = [];
	const imports = dir(1);
	const importsAt = imports.rva ? toOffset(imports.rva) : undefined;
	if (importsAt !== undefined) {
		const tableBytes = new View(await read(importsAt, Math.min(size - importsAt, 20 * 512)), true);
		for (let at = 0; at + 20 <= tableBytes.length; at += 20) {
			const nameRva = tableBytes.u32(at + 12);
			if (!nameRva && !tableBytes.u32(at) && !tableBytes.u32(at + 16)) break;
			const nameAt = toOffset(nameRva);
			if (nameAt === undefined) break;
			const name = cString(await read(nameAt, Math.min(size - nameAt, 256)));
			if (name) libraries.push(name);
		}
	}

	const isDll = !!(characteristics & 0x2000);
	const signature = dir(4);
	const checks: Check[] = optionalSize
		? [
				{
					name: 'Address randomisation (ASLR)',
					on: !!(dll & 0x40),
					detail:
						dll & 0x40
							? dll & 0x20
								? 'On, with high-entropy 64-bit addresses.'
								: 'On.'
							: 'Off: loads at a fixed address.',
				},
				{
					name: 'Data execution prevention (NX)',
					on: !!(dll & 0x100),
					detail: dll & 0x100 ? 'Data can’t be run as code.' : 'Not marked NX compatible.',
				},
				{
					name: 'Control flow guard',
					on: !!(dll & 0x4000),
					detail: dll & 0x4000 ? 'Indirect calls are checked.' : 'Not built with /guard:cf.',
				},
				{
					name: 'Code signature',
					on: signature.size > 0,
					detail:
						signature.size > 0 ? 'Carries an Authenticode signature (not verified here).' : 'Not signed.',
				},
			]
		: [];

	const built =
		timestamp && timestamp !== 0xffffffff
			? `${new Date(timestamp * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC (can be faked or a build hash)`
			: '';
	const regions: Region[] = sections.map((s) => ({
		name: s.name || '(unnamed section)',
		offset: s.raw,
		size: s.raw ? s.rawSize : 0,
		detail: [
			`address ${hex(imageBase + s.rva)}`,
			`${s.virtualSize.toLocaleString()} bytes in memory`,
			`${s.flags & 0x40000000 ? 'r' : '-'}${s.flags & 0x80000000 ? 'w' : '-'}${s.flags & 0x20000000 ? 'x' : '-'}`,
			s.flags & 0x20 ? 'code' : '',
		]
			.filter(Boolean)
			.join(' · '),
	}));
	if (signature.size > 0 && signature.rva + signature.size <= size) {
		regions.push({
			name: 'Signature',
			offset: signature.rva,
			size: signature.size,
			detail: 'Authenticode certificate table',
		});
	}
	const last = sections.reduce((end, s) => Math.max(end, s.raw + s.rawSize), 0);
	const overlayEnd = signature.size > 0 && signature.rva >= last ? signature.rva : size;
	if (last && overlayEnd > last) {
		regions.push({
			name: 'Overlay',
			offset: last,
			size: overlayEnd - last,
			detail: 'Data after the last section: installers and self-extracting archives keep their payload here',
		});
	}

	const summary: [string, string][] = [
		['Format', optionalSize ? `PE (Windows), ${plus ? '64' : '32'}-bit` : 'COFF object'],
		['Kind', isDll ? 'Library (DLL)' : characteristics & 2 ? 'Program (EXE)' : 'Object file'],
		['Processor', PE_MACHINES[machine] ?? `Machine ${hex(machine, 4)}`],
		['Runs as', optionalSize ? (PE_SUBSYSTEMS[subsystem] ?? `Subsystem ${subsystem}`) : ''],
		['Entry point', entry ? hex(imageBase + entry) : ''],
		['Preferred address', optionalSize ? hex(imageBase) : ''],
		['Build time', built],
		['.NET', dir(14).rva ? 'Yes: managed code (CLR header present)' : ''],
		['Debug data', dir(6).size ? 'Has a debug directory (often the path of a .pdb file)' : ''],
	];
	return { format: 'PE', summary: summary.filter(([, v]) => v), regions, libraries, checks, warnings };
}

// ---- Mach-O (macOS, iOS) ----------------------------------------------------------------------

const MACH_CPUS: Record<number, string> = {
	7: 'x86 (32-bit)',
	0x01000007: 'x86-64 (Intel)',
	12: 'ARM (32-bit)',
	0x0100000c: 'ARM64 (Apple silicon)',
	0x0200000c: 'ARM64 (32-bit pointers)',
	18: 'PowerPC',
	0x01000012: 'PowerPC 64',
};
const MACH_TYPES: Record<number, string> = {
	1: 'Object file',
	2: 'Program',
	4: 'Core dump',
	6: 'Dynamic library',
	7: 'Dynamic linker',
	8: 'Bundle (plug-in)',
	10: 'Debug symbols (dSYM)',
	11: 'Kernel extension',
};
const MACH_PLATFORMS: Record<number, string> = {
	1: 'macOS',
	2: 'iOS',
	3: 'tvOS',
	4: 'watchOS',
	6: 'Mac Catalyst',
	7: 'iOS simulator',
	11: 'visionOS',
};
const MACH_MAGIC: Record<number, [wide: boolean, little: boolean]> = {
	0xfeedface: [false, false],
	0xcefaedfe: [false, true],
	0xfeedfacf: [true, false],
	0xcffaedfe: [true, true],
};

const version = (v: number) => `${v >>> 16}.${(v >>> 8) & 0xff}${v & 0xff ? `.${v & 0xff}` : ''}`;

async function parseMachSlice(read: ReadAt, size: number, base: number): Promise<Executable | undefined> {
	const head = await read(base, Math.min(32, size - base));
	if (head.length < 28) return undefined;
	const kind = MACH_MAGIC[new DataView(head.buffer, head.byteOffset).getUint32(0)];
	if (!kind) return undefined;
	const [wide, little] = kind;
	const h = new View(head, little);
	const cpu = h.u32(4);
	const fileType = h.u32(12);
	const commandCount = h.u32(16);
	const commandBytes = h.u32(20);
	const flags = h.u32(24);
	const headerSize = wide ? 32 : 28;
	const warnings: string[] = [];
	if (base + headerSize + commandBytes > size)
		warnings.push('The load commands run past the end of the file.');
	const c = new View(
		await read(base + headerSize, Math.min(commandBytes, size - base - headerSize, 4 * 1024 * 1024)),
		little,
	);

	const regions: Region[] = [];
	const libraries: string[] = [];
	const rpaths: string[] = [];
	let uuid = '';
	let platform = '';
	let signed = false;
	let encrypted = false;
	let entry = 0;
	let at = 0;
	for (let i = 0; i < commandCount && c.has(at, 8); i++) {
		const cmd = c.u32(at);
		const cmdSize = c.u32(at + 4);
		if (cmdSize < 8 || !c.has(at, cmdSize)) {
			warnings.push('A load command is damaged; the list stops there.');
			break;
		}
		if (cmd === 0x1 || cmd === 0x19) {
			const seg = cmd === 0x19;
			const name = c.text(at + 8, 16);
			const fileoff = seg ? c.u64(at + 40) : c.u32(at + 32);
			const filesize = seg ? c.u64(at + 48) : c.u32(at + 36);
			const vmaddr = seg ? c.u64(at + 24) : c.u32(at + 24);
			const prot = c.u32(at + (seg ? 60 : 44));
			const count = c.u32(at + (seg ? 64 : 48));
			regions.push({
				name: name || '(unnamed segment)',
				offset: base + fileoff,
				size: filesize,
				detail: `segment · address ${hex(vmaddr)} · ${prot & 1 ? 'r' : '-'}${prot & 2 ? 'w' : '-'}${prot & 4 ? 'x' : '-'}`,
			});
			const first = at + (seg ? 72 : 56);
			const step = seg ? 80 : 68;
			for (let s = 0; s < count && c.has(first + s * step, step); s++) {
				const sect = first + s * step;
				const offset = c.u32(sect + (seg ? 48 : 40));
				regions.push({
					name: `${c.text(sect + 16, 16)},${c.text(sect, 16)}`,
					offset: base + offset,
					size: offset ? (seg ? c.u64(sect + 40) : c.u32(sect + 36)) : 0,
					detail: `section · address ${hex(seg ? c.u64(sect + 32) : c.u32(sect + 32))}`,
				});
			}
		} else if (cmd === 0xc || cmd === 0x80000018 || cmd === 0x8000001f || cmd === 0x20) {
			libraries.push(c.text(at + c.u32(at + 8), cmdSize - c.u32(at + 8)));
		} else if (cmd === 0x8000001c) {
			rpaths.push(c.text(at + c.u32(at + 8), cmdSize - c.u32(at + 8)));
		} else if (cmd === 0x1b) {
			const bytes = [...c.bytes.subarray(at + 8, at + 24)]
				.map((b) => b.toString(16).padStart(2, '0'))
				.join('');
			uuid = bytes.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5').toUpperCase();
		} else if (cmd === 0x32) {
			platform = `${MACH_PLATFORMS[c.u32(at + 8)] ?? `platform ${c.u32(at + 8)}`} ${version(c.u32(at + 12))} or later (SDK ${version(c.u32(at + 16))})`;
		} else if (cmd === 0x24 || cmd === 0x25 || cmd === 0x2f || cmd === 0x30) {
			const names: Record<number, string> = { 0x24: 'macOS', 0x25: 'iOS', 0x2f: 'tvOS', 0x30: 'watchOS' };
			platform = `${names[cmd]} ${version(c.u32(at + 8))} or later`;
		} else if (cmd === 0x1d) {
			signed = true;
			regions.push({
				name: 'Code signature',
				offset: base + c.u32(at + 8),
				size: c.u32(at + 12),
				detail: 'signature data',
			});
		} else if (cmd === 0x21 || cmd === 0x2c) {
			encrypted = c.u32(at + 16) !== 0;
		} else if (cmd === 0x80000028) {
			entry = c.u64(at + 8);
		}
		at += cmdSize;
	}

	const executable = fileType === 2;
	const checks: Check[] = [
		...(executable
			? [
					{
						name: 'Position independent (PIE)',
						on: !!(flags & 0x200000),
						detail: flags & 0x200000 ? 'Can load at a random address.' : 'Loads at a fixed address.',
					},
				]
			: []),
		{
			name: 'Code signature',
			on: signed,
			detail: signed ? 'Signed (not verified here).' : 'Not signed.',
		},
		...(flags & 0x20000
			? [{ name: 'Non-executable stack', on: false, detail: 'Allows running code on the stack.' }]
			: []),
	];
	const summary: [string, string][] = [
		['Format', `Mach-O, ${wide ? '64' : '32'}-bit, ${little ? 'little' : 'big'}-endian`],
		['Kind', MACH_TYPES[fileType] ?? `File type ${fileType}`],
		['Processor', MACH_CPUS[cpu] ?? `CPU type ${hex(cpu)}`],
		['Built for', platform],
		['Entry point', entry ? `file offset ${hex(base + entry)}` : ''],
		['UUID', uuid],
		['Library search paths', rpaths.join(', ')],
		['Encrypted', encrypted ? 'Yes (App Store FairPlay encryption)' : ''],
	];
	return { format: 'Mach-O', summary: summary.filter(([, v]) => v), regions, libraries, checks, warnings };
}

async function parseMachO(read: ReadAt, size: number, head: Uint8Array): Promise<Executable | undefined> {
	const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
	const magic = view.getUint32(0);
	if (magic !== 0xcafebabe && magic !== 0xcafebabf) return parseMachSlice(read, size, 0);
	// A universal binary: one slice per processor. (Java .class files share the magic number, but
	// their next field is a version of 45 or more, never a small count.)
	const count = view.getUint32(4);
	const wide = magic === 0xcafebabf;
	const step = wide ? 32 : 20;
	if (!count || count >= 45 || head.length < 8 + count * step) return undefined;
	const slices = Array.from({ length: count }, (_, i) => {
		const at = 8 + i * step;
		return {
			cpu: view.getUint32(at),
			offset: wide ? Number(view.getBigUint64(at + 8)) : view.getUint32(at + 8),
			size: wide ? Number(view.getBigUint64(at + 16)) : view.getUint32(at + 12),
		};
	});
	const first = slices.find((s) => s.offset + s.size <= size && s.size > 28);
	const inner = first ? await parseMachSlice(read, size, first.offset) : undefined;
	const names = slices.map((s) => MACH_CPUS[s.cpu] ?? `CPU type ${hex(s.cpu)}`);
	return {
		format: 'Mach-O',
		summary: [
			['Format', `Mach-O universal binary with ${count} ${count === 1 ? 'slice' : 'slices'}`],
			['Processors', names.join(', ')],
			...(inner ? inner.summary.filter(([key]) => key !== 'Format' && key !== 'Processor') : []),
		],
		regions: [
			...slices.map((s, i) => ({
				name: `Slice: ${names[i]}`,
				offset: s.offset,
				size: s.size,
				detail: 'a complete Mach-O file for this processor',
			})),
			...(inner?.regions ?? []),
		],
		libraries: inner?.libraries ?? [],
		checks: inner?.checks ?? [],
		warnings: [
			...(inner?.warnings ?? []),
			...(count > 1 && inner
				? [`Details below are for the first slice (${names[slices.indexOf(first!)]}).`]
				: []),
		],
	};
}

/** Recognise and read an executable. Returns undefined for any other kind of file. */
export async function parseExecutable(read: ReadAt, size: number): Promise<Executable | undefined> {
	if (size < 28) return undefined;
	const head = await read(0, Math.min(size, 4096));
	try {
		if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46 && size >= 52) {
			return await parseElf(read, size, head);
		}
		if (head[0] === 0x4d && head[1] === 0x5a && size >= 0x40) return await parsePe(read, size, head);
		const magic = new DataView(head.buffer, head.byteOffset, 4).getUint32(0);
		if (MACH_MAGIC[magic] || magic === 0xcafebabe || magic === 0xcafebabf) {
			return await parseMachO(read, size, head);
		}
	} catch {
		// A header that lies about its own layout: treat the file as plain bytes.
	}
	return undefined;
}
