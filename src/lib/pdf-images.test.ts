import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { components, filterChain, singleFilter, undoGeneralFilters, unpredict } from './pdf-images';

const hex = (bytes: Uint8Array) =>
	new TextEncoder().encode(`${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}>`);

describe('pdf-images', () => {
	it('reads colour components and single filters', async () => {
		const doc = await PDFDocument.create();
		const { context } = doc;
		const icc = context.register(context.stream('', { N: 3 }));
		expect(components(context, context.obj('DeviceGray'))).toBe(1);
		expect(components(context, context.obj(['ICCBased', icc]))).toBe(3);
		expect(components(context, context.obj('DeviceCMYK'))).toBeUndefined();
		const dict = context.obj({ Filter: ['FlateDecode'], DecodeParms: [{ Predictor: 12 }] });
		expect(singleFilter(dict)?.filter?.decodeText()).toBe('FlateDecode');
		expect(singleFilter(context.obj({ Filter: ['A85', 'Fl'] }))).toBeNull();
	});

	it('lists a filter chain, expanding abbreviations', async () => {
		const { context } = await PDFDocument.create();
		const chain = filterChain(
			context.obj({ Filter: ['AHx', 'Fl', 'DCT'], DecodeParms: [null, { Predictor: 2 }, null] }),
		);
		expect(chain?.map((s) => s.filter)).toEqual(['ASCIIHexDecode', 'FlateDecode', 'DCTDecode']);
		expect(chain?.[1]?.parms?.toString()).toContain('/Predictor 2');
		expect(filterChain(context.obj({}))).toEqual([]);
		expect(filterChain(context.obj({ Filter: 3 }))).toBeUndefined();
	});

	it('undoes general filters and stops at an image codec', async () => {
		const { context } = await PDFDocument.create();
		const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
		const flated = context.flateStream(jpeg).contents;
		const stream = PDFRawStream.of(context.obj({ Filter: ['AHx', 'Fl', 'DCT'] }), hex(flated));
		const { data, rest } = undoGeneralFilters(stream, filterChain(stream.dict)!);
		expect([...data]).toEqual([...jpeg]);
		expect(rest.map((s) => s.filter)).toEqual(['DCTDecode']);
	});

	it('undoes PNG predictors at any bit depth', () => {
		// 1-bit, 10 columns: 2 bytes a row; "Up" adds the row above byte by byte.
		const oneBit = new Uint8Array([0, 0b10100000, 0b11000000, 2, 0b01000000, 0b00000000]);
		expect([...unpredict(oneBit, 15, 1, 10, 1)!]).toEqual([0b10100000, 0b11000000, 0b11100000, 0b11000000]);
		// 16-bit grey, 2 columns: "Sub" looks 2 bytes back.
		const sixteen = new Uint8Array([1, 0x12, 0x34, 0x00, 0x01]);
		expect([...unpredict(sixteen, 11, 1, 2, 16)!]).toEqual([0x12, 0x34, 0x12, 0x35]);
	});

	it('undoes TIFF predictors on 8- and 16-bit samples', () => {
		expect([...unpredict(new Uint8Array([10, 20, 30, 5, 5, 5]), 2, 3, 2)!]).toEqual([10, 20, 30, 15, 25, 35]);
		// 16-bit: 0x01ff then +0x0002 = 0x0201 (the carry crosses the byte boundary).
		expect([...unpredict(new Uint8Array([0x01, 0xff, 0x00, 0x02]), 2, 1, 2, 16)!]).toEqual([
			0x01, 0xff, 0x02, 0x01,
		]);
		expect(unpredict(new Uint8Array([1, 2]), 2, 1, 4, 4)).toBeUndefined();
	});
});
