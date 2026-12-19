import { describe, expect, it } from 'vitest';
import { andFilter, cssColor, formatDuration, fromBase64, hexLines, payloadText } from './logic';

describe('fromBase64', () => {
	it('decodes bytes', () => expect([...fromBase64('AAH/')]).toEqual([0, 1, 255]));
});

describe('cssColor', () => {
	it('formats 24-bit colours', () => {
		expect(cssColor(0xffeedd)).toBe('#ffeedd');
		expect(cssColor(0x12)).toBe('#000012');
	});
});

describe('hexLines', () => {
	it('splits into lines of 16 with printable characters', () => {
		const bytes = new Uint8Array(18).map((_, i) => 0x41 + i);
		bytes[1] = 0x0a;
		const lines = hexLines(bytes);
		expect(lines).toHaveLength(2);
		expect(lines[0].offset).toBe('0000');
		expect(lines[1].offset).toBe('0010');
		expect(lines[0].bytes[0]).toEqual({ index: 0, hex: '41', char: 'A' });
		expect(lines[0].bytes[1].char).toBe('.');
		expect(lines[1].bytes.map((b) => b.index)).toEqual([16, 17]);
	});
});

describe('payloadText', () => {
	it('keeps text and line breaks, dots control bytes', () => {
		expect(payloadText(new TextEncoder().encode('GET / HTTP/1.1\r\n'))).toBe('GET / HTTP/1.1\r\n');
		expect(payloadText(new Uint8Array([0x41, 0x00, 0x01, 0x42]))).toBe('A..B');
	});
});

describe('formatDuration', () => {
	it('picks a sensible unit', () => {
		expect(formatDuration(0)).toBe('0 s');
		expect(formatDuration(0.0123)).toBe('12 ms');
		expect(formatDuration(5.5)).toBe('5.50 s');
		expect(formatDuration(125)).toBe('2 min 5 s');
		expect(formatDuration(7260)).toBe('2 h 1 min');
	});
});

describe('andFilter', () => {
	it('joins filters with &&, bracketing alternatives', () => {
		expect(andFilter('', 'http')).toBe('http');
		expect(andFilter('tcp', '')).toBe('tcp');
		expect(andFilter('dns || http', 'ip.src == 1.2.3.4')).toBe('(dns || http) && ip.src == 1.2.3.4');
	});
});
