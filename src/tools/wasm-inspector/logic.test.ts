import { describe, expect, it } from 'vitest';
import wabtInit from 'wabt';
import {
	describeOrigin,
	importGroups,
	largestFunctions,
	looksLikeWat,
	memoryText,
	parseWasm,
	sizeBreakdown,
	WasmError,
} from './logic';

const WAT = `(module $demo
	(import "env" "log" (func $log (param i32)))
	(import "env" "memory" (memory 1 4))
	(import "wasi_snapshot_preview1" "fd_write" (func $fd_write (param i32 i32 i32 i32) (result i32)))
	(global $counter (mut i32) (i32.const 0))
	(table 2 funcref)
	(func $add (export "add") (param i32 i32) (result i32)
		local.get 0
		local.get 1
		i32.add)
	(func $big (param i64) (result f64)
		(local i32)
		i32.const 1 call $log
		i32.const 2 call $log
		i32.const 3 call $log
		f64.const 1.5)
	(func $main (export "_start") call $big drop)
	(export "counter" (global $counter))
	(export "mem" (memory 0))
	(start $main)
	(data (i32.const 0) "hello"))`.replace('call $big drop', 'i64.const 1 call $big drop');

async function compile(wat: string, names = true): Promise<Uint8Array> {
	const wabt = await wabtInit();
	const parsed = wabt.parseWat('test.wat', wat);
	const { buffer } = parsed.toBinary({ write_debug_names: names });
	parsed.destroy();
	return buffer;
}

describe('parseWasm', () => {
	it('reads imports, exports, functions and memory', async () => {
		const module = parseWasm(await compile(WAT));
		expect(module.kind).toBe('module');
		expect(module.version).toBe(1);
		expect(module.warnings).toEqual([]);
		expect(module.moduleName).toBe('demo');
		expect(module.imports).toEqual([
			{ module: 'env', name: 'log', kind: 'function', detail: '(i32) → nothing' },
			{
				module: 'env',
				name: 'memory',
				kind: 'memory',
				detail: 'starts at 64 KiB (1 page), can grow to 256 KiB',
			},
			{
				module: 'wasi_snapshot_preview1',
				name: 'fd_write',
				kind: 'function',
				detail: '(i32, i32, i32, i32) → i32',
			},
		]);
		expect(module.exports).toEqual([
			{ name: 'add', kind: 'function', index: 2, detail: '(i32, i32) → i32' },
			{ name: '_start', kind: 'function', index: 4, detail: '() → nothing' },
			{ name: 'counter', kind: 'global', index: 0, detail: 'mutable i32' },
			{ name: 'mem', kind: 'memory', index: 0, detail: 'starts at 64 KiB (1 page), can grow to 256 KiB' },
		]);
		expect(module.functions.map((f) => [f.index, f.name, f.signature])).toEqual([
			[2, 'add', '(i32, i32) → i32'],
			[3, 'big', '(i64) → f64'],
			[4, 'main', '() → nothing'],
		]);
		expect(module.startFunction).toBe(4);
		expect(module.globals).toBe(1);
		expect(module.dataSegments).toBe(1);
		expect(module.tables).toEqual([
			{ type: 'funcref', limits: { min: 2, max: undefined, shared: false, memory64: false } },
		]);
		expect(module.hasNames).toBe(true);
	});

	it('falls back to export names without a name section', async () => {
		const module = parseWasm(await compile(WAT, false));
		expect(module.hasNames).toBe(false);
		expect(module.functions.map((f) => f.name)).toEqual(['add', '', '_start']);
	});

	it('finds the biggest functions and where the bytes go', async () => {
		const bytes = await compile(WAT);
		const module = parseWasm(bytes);
		expect(largestFunctions(module, 1)[0]!.name).toBe('big');
		const breakdown = sizeBreakdown(module);
		expect(breakdown.reduce((sum, part) => sum + part.size, 0)).toBe(bytes.length);
		expect(breakdown.some((part) => part.name === 'custom: name')).toBe(true);
		expect(breakdown[0]!.size).toBeGreaterThanOrEqual(breakdown.at(-1)!.size);
	});

	it('groups imports and guesses the toolchain', async () => {
		const module = parseWasm(await compile(WAT));
		expect(importGroups(module).map((g) => [g.module, g.imports.length])).toEqual([
			['env', 2],
			['wasi_snapshot_preview1', 1],
		]);
		expect(describeOrigin(module)).toBe('Uses WASI (a system interface)');
	});

	it('reads producers, target features and the source map link', () => {
		const text = (s: string) => [s.length, ...new TextEncoder().encode(s)];
		const custom = (name: string, body: number[]) => {
			const content = [...text(name), ...body];
			return [0, content.length, ...content];
		};
		const bytes = new Uint8Array([
			0,
			0x61,
			0x73,
			0x6d,
			1,
			0,
			0,
			0,
			...custom('producers', [1, ...text('language'), 1, ...text('Rust'), ...text('1.80')]),
			...custom('target_features', [2, 0x2b, ...text('simd128'), 0x2d, ...text('atomics')]),
			...custom('sourceMappingURL', text('app.wasm.map')),
			...custom('.debug_info', [1, 2, 3]),
		]);
		const module = parseWasm(bytes);
		expect(module.producers).toEqual([{ field: 'language', values: [{ name: 'Rust', version: '1.80' }] }]);
		expect(module.features).toEqual(['simd128', '-atomics']);
		expect(module.sourceMapUrl).toBe('app.wasm.map');
		expect(module.hasDebugInfo).toBe(true);
		expect(describeOrigin(module)).toBe('Rust 1.80');
		expect(sizeBreakdown(module).some((part) => part.name === 'debug info')).toBe(true);
	});

	it('rejects other files and reports damage without giving up', async () => {
		expect(() => parseWasm(new TextEncoder().encode('(module)'))).toThrow(WasmError);
		expect(() => parseWasm(new Uint8Array(3))).toThrow(/not a WebAssembly binary/);
		const bytes = await compile(WAT);
		const cut = parseWasm(bytes.subarray(0, bytes.length - 10));
		expect(cut.warnings.join(' ')).toMatch(/cut short/);
		expect(cut.imports).toHaveLength(3);
	});

	it('recognises components', () => {
		const module = parseWasm(new Uint8Array([0, 0x61, 0x73, 0x6d, 0x0d, 0, 1, 0]));
		expect(module.kind).toBe('component');
		expect(module.warnings[0]).toMatch(/component/);
	});
});

describe('helpers', () => {
	it('describes memory limits', () => {
		expect(memoryText({ min: 256, max: undefined, shared: false, memory64: false })).toBe(
			'starts at 16 MiB (256 pages), no maximum',
		);
		expect(memoryText({ min: 1, max: 65536, shared: true, memory64: false })).toBe(
			'starts at 64 KiB (1 page), can grow to 4 GiB, shared between threads',
		);
	});

	it('tells text from binary', () => {
		expect(looksLikeWat('(module)')).toBe(true);
		expect(looksLikeWat(';; a comment\n (module (func))')).toBe(true);
		expect(looksLikeWat('{"json": true}')).toBe(false);
	});
});
