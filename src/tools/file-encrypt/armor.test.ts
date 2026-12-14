import { armor as typage } from 'age-encryption';
import { describe, expect, it } from 'vitest';
import { ArmorError, armor, armorStream, dearmor, dearmorStream } from './armor';

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** A deterministic pseudo-random generator, so the fuzz cases are the same on every run. */
function prng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x80000000;
	};
}

async function pipe(bytes: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>, chunk: number) {
	const parts: Uint8Array[] = [];
	const input = new ReadableStream<Uint8Array>({
		start(controller) {
			for (let i = 0; i < bytes.length; i += chunk) controller.enqueue(bytes.slice(i, i + chunk));
			controller.close();
		},
	});
	const reader = input.pipeThrough(stream).getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		parts.push(value);
	}
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

const SIZES = [1, 2, 3, 47, 48, 49, 95, 96, 97, 1000, 65_536, 200_001];
const bytesOf = (n: number) => new Uint8Array(n).map((_, i) => (i * 31 + (i >> 8)) & 0xff);

describe('armour', () => {
	it('writes exactly what typage writes, whole or streamed in odd chunks', async () => {
		for (const size of SIZES) {
			const bytes = bytesOf(size);
			const expected = typage.encode(bytes);
			expect(armor(bytes)).toBe(expected);
			for (const chunk of [1, 7, 4096, 65_536]) {
				if (chunk === 1 && size > 5000) continue;
				expect(decode(await pipe(bytes, armorStream(), chunk))).toBe(expected);
			}
		}
	});

	it('reads back what it writes, streamed in odd chunks, with CRLF and surrounding whitespace', async () => {
		for (const size of SIZES) {
			const bytes = bytesOf(size);
			const text = armor(bytes);
			expect(dearmor(text)).toEqual(bytes);
			const crlf = `\r\n\t ${text.replaceAll('\n', '\r\n')}\n  \n`;
			expect(dearmor(crlf)).toEqual(bytes);
			for (const chunk of [1, 5, 65, 4096]) {
				if (chunk === 1 && size > 5000) continue;
				expect(await pipe(new TextEncoder().encode(crlf), dearmorStream(), chunk)).toEqual(bytes);
			}
		}
		// No final newline, or trailing spaces on the END line.
		expect(dearmor(armor(bytesOf(10)).trimEnd())).toEqual(bytesOf(10));
		expect(dearmor(`${armor(bytesOf(10)).trimEnd()}   `)).toEqual(bytesOf(10));
	});

	it('accepts and rejects exactly what typage does (differential fuzzing)', () => {
		const random = prng(42);
		const pick = (s: string) => s[Math.floor(random() * s.length)]!;
		const mutations: ((text: string) => string)[] = [
			(t) => {
				const at = Math.floor(random() * t.length);
				return t.slice(0, at) + pick('A+/=\n\r -x\t') + t.slice(at + 1);
			},
			(t) => {
				const at = Math.floor(random() * t.length);
				return t.slice(0, at) + pick('A=\n ') + t.slice(at);
			},
			(t) => {
				const at = Math.floor(random() * t.length);
				return t.slice(0, at) + t.slice(at + 1);
			},
		];
		let accepted = 0;
		let rejected = 0;
		for (let n = 0; n < 3000; n++) {
			const text = armor(bytesOf(1 + Math.floor(random() * 150)));
			const mutated = mutations[n % mutations.length]!(text);
			let expected: Uint8Array | 'error';
			try {
				expected = typage.decode(mutated);
			} catch {
				expected = 'error';
			}
			let actual: Uint8Array | 'error';
			try {
				actual = dearmor(mutated);
			} catch (err) {
				expect(err).toBeInstanceOf(ArmorError);
				actual = 'error';
			}
			expect(actual, JSON.stringify(mutated)).toEqual(expected);
			if (actual === 'error') rejected++;
			else accepted++;
		}
		// Both outcomes were exercised.
		expect(accepted).toBeGreaterThan(100);
		expect(rejected).toBeGreaterThan(1000);
	});

	it('explains what is wrong', () => {
		expect(() => dearmor('')).toThrow('it is empty');
		expect(() => dearmor('-----BEGIN AGE ENCRYPTED FILE-----\nAAAA\n')).toThrow('END');
		expect(() => dearmor('hello')).toThrow('BEGIN');
		expect(() => dearmor(`${armor(bytesOf(3))}junk`)).toThrow('after the END line');
		expect(() => dearmor(`-----BEGIN AGE ENCRYPTED FILE-----\n${'A'.repeat(200)}`)).toThrow('too long');
	});
});
