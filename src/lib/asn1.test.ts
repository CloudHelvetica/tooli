import { describe, expect, it } from 'vitest';
import {
	Asn1Error,
	base64ToBytes,
	bitLength,
	bytesToBase64Url,
	encodeDer,
	encodeOid,
	parseDer,
	parsePem,
	readInteger,
	readOid,
	readString,
	readTime,
	TAG,
	toHex,
} from './asn1';

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('asn1', () => {
	it('parses nested structures', () => {
		// SEQUENCE { INTEGER 5, OCTET STRING "hi", [0] { NULL } }
		const der = bytes(0x30, 0x0b, 0x02, 0x01, 0x05, 0x04, 0x02, 0x68, 0x69, 0xa0, 0x02, 0x05, 0x00);
		const node = parseDer(der);
		expect(node).toMatchObject({ cls: 0, constructed: true, tag: TAG.SEQUENCE });
		expect(node.children.map((c) => [c.cls, c.tag])).toEqual([
			[0, TAG.INTEGER],
			[0, TAG.OCTET_STRING],
			[2, 0],
		]);
		expect(readInteger(node.children[0]!)).toBe(5n);
		expect(node.children[2]!.children[0]!.tag).toBe(TAG.NULL);
	});

	it('reads long-form lengths', () => {
		const content = new Uint8Array(300).fill(0x41);
		const node = parseDer(encodeDer(0x04, content));
		expect(node.der.subarray(0, 4)).toEqual(bytes(0x04, 0x82, 0x01, 0x2c));
		expect(node.value.length).toBe(300);
	});

	it('rejects truncated, indefinite, oversized and trailing data', () => {
		expect(() => parseDer(bytes(0x30, 0x05, 0x02, 0x01))).toThrow(/cut short/);
		expect(() => parseDer(bytes(0x30, 0x80, 0x00, 0x00))).toThrow(/Indefinite/);
		expect(() => parseDer(bytes(0x04, 0x85, 1, 0, 0, 0, 0))).toThrow(/too large/);
		expect(() => parseDer(bytes(0x04, 0x84, 0xff, 0xff, 0xff, 0xff))).toThrow(/cut short/);
		expect(() => parseDer(bytes(0x05, 0x00, 0x00))).toThrow(/extra data/);
		expect(() => parseDer(bytes(0x30, 0x03, 0x02, 0x05, 0x00))).toThrow(Asn1Error);
		expect(() => parseDer(bytes())).toThrow(/cut short/);
	});

	it('limits nesting depth', () => {
		let der: Uint8Array = bytes(0x05, 0x00);
		for (let i = 0; i < 60; i++) der = encodeDer(0x30, der);
		expect(() => parseDer(der)).toThrow(/nested too deeply/);
	});

	it('reads and writes object identifiers', () => {
		for (const oid of [
			'1.2.840.113549.1.1.11',
			'2.5.29.17',
			'0.9.2342.19200300.100.1.25',
			'2.25.329800735698586629295641978511506172918',
		]) {
			expect(readOid(parseDer(encodeOid(oid)))).toBe(oid);
		}
		expect(toHex(encodeOid('1.2.840.113549'), '')).toBe('06062A864886F70D');
	});

	it('reads negative integers', () => {
		expect(readInteger(parseDer(bytes(0x02, 0x01, 0xff)))).toBe(-1n);
		expect(readInteger(parseDer(bytes(0x02, 0x02, 0x00, 0x80)))).toBe(128n);
	});

	it('decodes string types', () => {
		expect(readString(parseDer(encodeDer(0x0c, new TextEncoder().encode('Zürich ✓'))))).toBe('Zürich ✓');
		expect(readString(parseDer(bytes(0x1e, 0x04, 0x00, 0x48, 0x00, 0x69)))).toBe('Hi');
		expect(readString(parseDer(bytes(0x13, 0x02, 0x43, 0x48)))).toBe('CH');
	});

	it('reads UTCTime and GeneralizedTime', () => {
		const time = (tag: number, text: string) =>
			readTime(parseDer(encodeDer(tag, new TextEncoder().encode(text))));
		expect(time(0x17, '491231235959Z').toISOString()).toBe('2049-12-31T23:59:59.000Z');
		expect(time(0x17, '500101000000Z').toISOString()).toBe('1950-01-01T00:00:00.000Z');
		expect(time(0x18, '21221011141741Z').toISOString()).toBe('2122-10-11T14:17:41.000Z');
		expect(time(0x18, '20240101120000+0200').toISOString()).toBe('2024-01-01T10:00:00.000Z');
		expect(() => time(0x17, 'garbage')).toThrow(/not a valid time/);
	});

	it('handles PEM, base64 and bit lengths', () => {
		const pem =
			'-----BEGIN THING-----\nProc-Type: 4,ENCRYPTED\n\nBQA=\n-----END THING-----\n-----BEGIN OTHER-----\nAgEF\n-----END OTHER-----';
		expect(parsePem(pem)).toEqual([
			{ label: 'THING', der: bytes(0x05, 0x00) },
			{ label: 'OTHER', der: bytes(0x02, 0x01, 0x05) },
		]);
		expect(base64ToBytes('_-8')).toEqual(bytes(0xff, 0xef));
		expect(() => base64ToBytes('a')).toThrow(/base64/);
		expect(bytesToBase64Url(bytes(0xff, 0xef))).toBe('_-8');
		expect(bitLength(bytes(0x00, 0x01, 0x00))).toBe(9);
		expect(bitLength(bytes(0x80, 0, 0))).toBe(24);
		expect(bitLength(bytes(0))).toBe(0);
	});
});
