/**
 * Reads the structure of a WebAssembly binary: its sections, imports, exports, function sizes and
 * the metadata toolchains leave in custom sections. Pure, bounds-checked, and independent of what
 * the browser's own WebAssembly engine supports.
 */

export class WasmError extends Error {}

export type ExternKind = 'function' | 'table' | 'memory' | 'global' | 'tag';

export interface FuncType {
	params: string[];
	results: string[];
}

export interface Limits {
	min: number;
	max?: number;
	shared: boolean;
	memory64: boolean;
}

export interface WasmImport {
	module: string;
	name: string;
	kind: ExternKind;
	/** A function's signature, a global's type or a memory's or table's limits, as text. */
	detail: string;
}

export interface WasmExport {
	name: string;
	kind: ExternKind;
	index: number;
	detail: string;
}

export interface WasmSection {
	id: number;
	name: string;
	/** Offset of the section's contents in the file, and their size in bytes. */
	offset: number;
	size: number;
}

export interface WasmFunction {
	/** Index in the function index space (imports come first). */
	index: number;
	name: string;
	signature: string;
	/** Bytes of code, locals included. */
	size: number;
	offset: number;
}

export interface WasmModule {
	kind: 'module' | 'component';
	version: number;
	size: number;
	sections: WasmSection[];
	imports: WasmImport[];
	exports: WasmExport[];
	/** Functions defined in the module, in index order. */
	functions: WasmFunction[];
	memories: Limits[];
	tables: { type: string; limits: Limits }[];
	globals: number;
	dataSegments: number;
	elementSegments: number;
	startFunction?: number;
	moduleName?: string;
	/** From the "producers" section: language, tools and SDKs that made the module. */
	producers: { field: string; values: { name: string; version: string }[] }[];
	/** From "target_features": the WebAssembly features the module was built to use. */
	features: string[];
	sourceMapUrl?: string;
	/** True when the name section had function names. */
	hasNames: boolean;
	/** True when DWARF or other debug sections are present. */
	hasDebugInfo: boolean;
	/** Things the reader couldn't make sense of; the rest of the result is still good. */
	warnings: string[];
}

const SECTION_NAMES = [
	'custom',
	'type',
	'import',
	'function',
	'table',
	'memory',
	'global',
	'export',
	'start',
	'element',
	'code',
	'data',
	'data count',
	'tag',
];

const KINDS: ExternKind[] = ['function', 'table', 'memory', 'global', 'tag'];

const VALUE_TYPES: Record<number, string> = {
	0x7f: 'i32',
	0x7e: 'i64',
	0x7d: 'f32',
	0x7c: 'f64',
	0x7b: 'v128',
	0x70: 'funcref',
	0x6f: 'externref',
	0x6e: 'anyref',
	0x6d: 'eqref',
	0x6c: 'i31ref',
	0x6b: 'structref',
	0x6a: 'arrayref',
	0x69: 'exnref',
	0x71: 'nullref',
	0x72: 'nullexternref',
	0x73: 'nullfuncref',
	0x78: 'i8',
	0x77: 'i16',
};

const utf8 = new TextDecoder('utf-8', { fatal: false });

class Reader {
	pos: number;
	constructor(
		readonly bytes: Uint8Array,
		start = 0,
		readonly end = bytes.length,
	) {
		this.pos = start;
	}
	get done(): boolean {
		return this.pos >= this.end;
	}
	byte(): number {
		if (this.pos >= this.end) throw new WasmError('The file ends in the middle of a section.');
		return this.bytes[this.pos++]!;
	}
	/** Unsigned LEB128, up to 64 bits (values past 2^53 lose precision, which sizes never reach). */
	u(): number {
		let result = 0;
		let scale = 1;
		for (let i = 0; i < 10; i++) {
			const byte = this.byte();
			result += (byte & 0x7f) * scale;
			if (!(byte & 0x80)) return result;
			scale *= 128;
		}
		throw new WasmError('A number in the file is malformed.');
	}
	/** Signed LEB128 (used for type indexes inside reference types). */
	s(): number {
		let result = 0;
		let scale = 1;
		for (let i = 0; i < 10; i++) {
			const byte = this.byte();
			result += (byte & 0x7f) * scale;
			scale *= 128;
			if (!(byte & 0x80)) return byte & 0x40 ? result - scale : result;
		}
		throw new WasmError('A number in the file is malformed.');
	}
	take(length: number): Uint8Array {
		if (length < 0 || this.pos + length > this.end) {
			throw new WasmError('The file ends in the middle of a section.');
		}
		const out = this.bytes.subarray(this.pos, this.pos + length);
		this.pos += length;
		return out;
	}
	name(): string {
		return utf8.decode(this.take(this.u()));
	}
	sub(length: number): Reader {
		const start = this.pos;
		this.take(length);
		return new Reader(this.bytes, start, start + length);
	}
}

function heapType(r: Reader): string {
	const value = r.s();
	if (value >= 0) return `(type ${value})`;
	return (VALUE_TYPES[value + 0x80] ?? `heap${value}`).replace(/ref$/, '');
}

function valueType(r: Reader): string {
	const byte = r.byte();
	if (byte === 0x64) return `(ref ${heapType(r)})`;
	if (byte === 0x63) return `(ref null ${heapType(r)})`;
	const known = VALUE_TYPES[byte];
	if (!known) throw new WasmError(`Unknown value type 0x${byte.toString(16)}.`);
	return known;
}

function limits(r: Reader): Limits {
	const flags = r.byte();
	const min = r.u();
	const max = flags & 1 ? r.u() : undefined;
	return { min, max, shared: !!(flags & 2), memory64: !!(flags & 4) };
}

export function signature(type: FuncType | undefined): string {
	if (!type) return '';
	return `(${type.params.join(', ')}) → ${type.results.length ? type.results.join(', ') : 'nothing'}`;
}

const PAGE = 65536;

function pages(count: number): string {
	const bytes = count * PAGE;
	if (bytes >= 1024 ** 3) return `${+(bytes / 1024 ** 3).toFixed(2)} GiB`;
	if (bytes >= 1024 ** 2) return `${+(bytes / 1024 ** 2).toFixed(2)} MiB`;
	return `${bytes / 1024} KiB`;
}

export function memoryText(l: Limits): string {
	const parts = [`starts at ${pages(l.min)} (${l.min} ${l.min === 1 ? 'page' : 'pages'})`];
	parts.push(l.max === undefined ? 'no maximum' : `can grow to ${pages(l.max)}`);
	if (l.shared) parts.push('shared between threads');
	if (l.memory64) parts.push('64-bit addresses');
	return parts.join(', ');
}

function tableText(type: string, l: Limits): string {
	return `${type}, ${l.min} entries${l.max === undefined ? '' : `, up to ${l.max}`}`;
}

/** Function types only. Returns undefined for entries that are GC struct or array types. */
function readTypes(r: Reader, warnings: string[]): (FuncType | undefined)[] {
	const types: (FuncType | undefined)[] = [];
	const count = r.u();
	const one = (): FuncType | undefined => {
		let form = r.byte();
		if (form === 0x50 || form === 0x4f) {
			// sub / sub final: supertypes, then the type itself.
			for (let n = r.u(); n > 0; n--) r.u();
			form = r.byte();
		}
		if (form === 0x60) {
			const params = Array.from({ length: r.u() }, () => valueType(r));
			const results = Array.from({ length: r.u() }, () => valueType(r));
			return { params, results };
		}
		const field = () => {
			const storage = r.byte();
			if (storage !== 0x78 && storage !== 0x77) {
				r.pos--;
				valueType(r);
			}
			r.byte();
		};
		if (form === 0x5f) for (let n = r.u(); n > 0; n--) field();
		else if (form === 0x5e) field();
		else throw new WasmError(`Unknown type form 0x${form.toString(16)}.`);
		return undefined;
	};
	try {
		for (let i = 0; i < count; i++) {
			if (r.bytes[r.pos] === 0x4e) {
				r.byte();
				for (let n = r.u(); n > 0; n--) types.push(one());
			} else types.push(one());
		}
	} catch (err) {
		warnings.push(`Some types couldn't be read (${(err as Error).message}), so signatures may be missing.`);
	}
	return types;
}

function nameMap(r: Reader): Map<number, string> {
	const map = new Map<number, string>();
	for (let n = r.u(); n > 0; n--) map.set(r.u(), r.name());
	return map;
}

/** Parse a WebAssembly binary. Throws WasmError if it isn't one. */
export function parseWasm(bytes: Uint8Array): WasmModule {
	if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
		throw new WasmError('This is not a WebAssembly binary: it doesn’t start with “\\0asm”.');
	}
	const version = bytes[4]! | (bytes[5]! << 8);
	const layer = bytes[6]! | (bytes[7]! << 8);
	const module: WasmModule = {
		kind: layer === 1 ? 'component' : 'module',
		version,
		size: bytes.length,
		sections: [],
		imports: [],
		exports: [],
		functions: [],
		memories: [],
		tables: [],
		globals: 0,
		dataSegments: 0,
		elementSegments: 0,
		producers: [],
		features: [],
		hasNames: false,
		hasDebugInfo: false,
		warnings: [],
	};
	if (module.kind === 'component') {
		module.warnings.push(
			'This is a WebAssembly component (the component model), which wraps core modules. Only core modules can be inspected here.',
		);
		return module;
	}
	if (version !== 1) module.warnings.push(`Unusual WebAssembly version ${version}; reading it as version 1.`);

	let types: (FuncType | undefined)[] = [];
	const importedTypes: number[] = [];
	const importedGlobals: string[] = [];
	const definedTypes: number[] = [];
	const globalTypes: string[] = [];
	const bodies: { offset: number; size: number }[] = [];
	const exportsRaw: { name: string; kind: number; index: number }[] = [];
	let functionNames = new Map<number, string>();

	const top = new Reader(bytes, 8);
	while (!top.done) {
		const id = top.byte();
		const size = top.u();
		if (top.pos + size > bytes.length) {
			module.warnings.push('The file is cut short: its last section runs past the end.');
			break;
		}
		const r = top.sub(size);
		const section: WasmSection = { id, name: SECTION_NAMES[id] ?? `unknown (${id})`, offset: r.pos, size };
		module.sections.push(section);
		try {
			switch (id) {
				case 0: {
					const name = r.name();
					section.name = `custom: ${name}`;
					if (name === 'name') {
						while (!r.done) {
							const sub = r.byte();
							const body = r.sub(r.u());
							if (sub === 0) module.moduleName = body.name();
							else if (sub === 1) functionNames = nameMap(body);
						}
						module.hasNames = functionNames.size > 0;
					} else if (name === 'producers') {
						for (let n = r.u(); n > 0; n--) {
							const field = r.name();
							const values = Array.from({ length: r.u() }, () => ({ name: r.name(), version: r.name() }));
							module.producers.push({ field, values });
						}
					} else if (name === 'target_features') {
						for (let n = r.u(); n > 0; n--) {
							const prefix = String.fromCharCode(r.byte());
							const feature = r.name();
							module.features.push(prefix === '+' ? feature : `${prefix}${feature}`);
						}
					} else if (name === 'sourceMappingURL') {
						module.sourceMapUrl = r.name();
					} else if (name.startsWith('.debug_') || name === 'external_debug_info') {
						module.hasDebugInfo = true;
					}
					break;
				}
				case 1:
					types = readTypes(r, module.warnings);
					break;
				case 2:
					for (let n = r.u(); n > 0; n--) {
						const mod = r.name();
						const name = r.name();
						const kind = r.byte();
						let detail = '';
						if (kind === 0) {
							const type = r.u();
							importedTypes.push(type);
							detail = signature(types[type]);
						} else if (kind === 1) {
							const type = valueType(r);
							detail = tableText(type, limits(r));
						} else if (kind === 2) {
							detail = memoryText(limits(r));
						} else if (kind === 3) {
							const type = valueType(r);
							detail = r.byte() ? `mutable ${type}` : type;
							importedGlobals.push(detail);
						} else if (kind === 4) {
							r.byte();
							detail = signature(types[r.u()]);
						} else throw new WasmError(`Unknown import kind ${kind}.`);
						module.imports.push({ module: mod, name, kind: KINDS[kind]!, detail });
					}
					break;
				case 3:
					for (let n = r.u(); n > 0; n--) definedTypes.push(r.u());
					break;
				case 4:
					for (let n = r.u(); n > 0; n--) {
						if (r.bytes[r.pos] === 0x40) {
							// A table with an initialiser expression: its length is not knowable without decoding code.
							module.warnings.push('A table has an initial value, so the tables list may be incomplete.');
							break;
						}
						const type = valueType(r);
						module.tables.push({ type, limits: limits(r) });
					}
					break;
				case 5:
					for (let n = r.u(); n > 0; n--) module.memories.push(limits(r));
					break;
				case 6: {
					module.globals = r.u();
					// Only the first global's type is cheap to read; the rest follow init expressions.
					if (module.globals > 0) {
						const type = valueType(r);
						globalTypes.push(r.byte() ? `mutable ${type}` : type);
					}
					break;
				}
				case 7:
					for (let n = r.u(); n > 0; n--) {
						exportsRaw.push({ name: r.name(), kind: r.byte(), index: r.u() });
					}
					break;
				case 8:
					module.startFunction = r.u();
					break;
				case 9:
					module.elementSegments = r.u();
					break;
				case 10:
					for (let n = r.u(); n > 0; n--) {
						const bodySize = r.u();
						bodies.push({ offset: r.pos, size: bodySize });
						r.take(bodySize);
					}
					break;
				case 11:
					module.dataSegments = r.u();
					break;
				default:
					break;
			}
		} catch (err) {
			module.warnings.push(`The ${section.name} section is damaged: ${(err as Error).message}`);
		}
	}

	const imported = importedTypes.length;
	const exportNames = new Map<number, string>();
	for (const e of exportsRaw) if (e.kind === 0 && !exportNames.has(e.index)) exportNames.set(e.index, e.name);
	const functionName = (index: number) => functionNames.get(index) ?? exportNames.get(index) ?? '';
	const typeOfFunction = (index: number) =>
		types[index < imported ? importedTypes[index]! : definedTypes[index - imported]!];

	if (bodies.length !== definedTypes.length && (bodies.length || definedTypes.length)) {
		module.warnings.push(
			`The function and code sections disagree (${definedTypes.length} declared, ${bodies.length} bodies).`,
		);
	}
	module.functions = bodies.map((body, i) => ({
		index: imported + i,
		name: functionName(imported + i),
		signature: signature(types[definedTypes[i]!]),
		size: body.size,
		offset: body.offset,
	}));

	const importedMemories = module.imports.filter((i) => i.kind === 'memory');
	const importedTables = module.imports.filter((i) => i.kind === 'table');
	module.exports = exportsRaw.map((e) => {
		const kind = KINDS[e.kind] ?? 'function';
		let detail = '';
		if (kind === 'function') detail = signature(typeOfFunction(e.index));
		else if (kind === 'memory') {
			const own = module.memories[e.index - importedMemories.length];
			detail = own ? memoryText(own) : (importedMemories[e.index]?.detail ?? '');
		} else if (kind === 'table') {
			const own = module.tables[e.index - importedTables.length];
			detail = own ? tableText(own.type, own.limits) : (importedTables[e.index]?.detail ?? '');
		} else if (kind === 'global') {
			detail =
				e.index < importedGlobals.length
					? importedGlobals[e.index]!
					: e.index === importedGlobals.length
						? (globalTypes[0] ?? '')
						: '';
		}
		return { name: e.name, kind, index: e.index, detail };
	});
	return module;
}

/** Where the bytes go: each section's share of the file, largest first. */
export function sizeBreakdown(module: WasmModule): { name: string; size: number; share: number }[] {
	const groups = new Map<string, number>();
	let counted = 0;
	for (const s of module.sections) {
		const name = s.id === 0 && s.name.startsWith('custom: .debug') ? 'debug info' : s.name;
		groups.set(name, (groups.get(name) ?? 0) + s.size);
		counted += s.size;
	}
	const overhead = module.size - counted;
	if (overhead > 0) groups.set('headers', overhead);
	return [...groups]
		.map(([name, size]) => ({ name, size, share: module.size ? size / module.size : 0 }))
		.sort((a, b) => b.size - a.size);
}

/** The `count` functions with the most code. */
export function largestFunctions(module: WasmModule, count = 25): WasmFunction[] {
	return [...module.functions].sort((a, b) => b.size - a.size).slice(0, count);
}

/** Imports grouped by the module they come from, in first-seen order. */
export function importGroups(module: WasmModule): { module: string; imports: WasmImport[] }[] {
	const groups = new Map<string, WasmImport[]>();
	for (const i of module.imports) {
		if (!groups.has(i.module)) groups.set(i.module, []);
		groups.get(i.module)!.push(i);
	}
	return [...groups].map(([name, imports]) => ({ module: name, imports }));
}

/** A guess at the toolchain, from telltale imports and the producers section. */
export function describeOrigin(module: WasmModule): string {
	const tools = module.producers.flatMap((p) =>
		p.values.map((v) => (v.version ? `${v.name} ${v.version}` : v.name)),
	);
	if (tools.length) return tools.join(', ');
	const from = new Set(module.imports.map((i) => i.module));
	if (from.has('wasi_snapshot_preview1') || from.has('wasi_unstable'))
		return 'Uses WASI (a system interface)';
	if ([...from].some((m) => m.startsWith('__wbindgen') || m === 'wbg'))
		return 'Looks like Rust with wasm-bindgen';
	if (module.imports.some((i) => i.module === 'env' && i.name.startsWith('emscripten_')))
		return 'Looks like Emscripten (C or C++)';
	if (from.has('go') || from.has('gojs')) return 'Looks like Go';
	return '';
}

export function looksLikeWat(text: string): boolean {
	return /^\s*(;;[^\n]*\n\s*|\(;[\s\S]*?;\)\s*)*\(\s*(module|component)\b/.test(text);
}
