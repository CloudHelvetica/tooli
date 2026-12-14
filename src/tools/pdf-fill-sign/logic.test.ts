import { deflateSync } from 'node:zlib';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFPage } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { PNG_SIGNATURE, pngChunk } from '~/lib/testing/images';
import { viewPages } from '~/lib/testing/pdfjs';
import { concatBytes } from '~/lib/zip';
import {
	changedValues,
	describeChanges,
	fillAndSign,
	fitInBox,
	freeSignatureBox,
	isSigned,
	readForm,
	type FormField,
	type Placement,
} from './logic';

/** A real, decodable 2×1 PNG: one black pixel, one transparent. */
function png(): Uint8Array {
	const ihdr = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
	const rows = new Uint8Array([0, 0, 0, 0, 255, 0, 0, 0, 0]);
	return concatBytes([
		PNG_SIGNATURE,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', new Uint8Array(deflateSync(rows))),
		pngChunk('IEND', new Uint8Array()),
	]);
}

/** Add an unsigned signature field (pdf-lib can't create one) with a widget on `page`. */
function addSignatureField(doc: PDFDocument, page: PDFPage, name: string, rect: number[]): void {
	const widget = doc.context.obj({
		Type: 'Annot',
		Subtype: 'Widget',
		FT: 'Sig',
		T: PDFHexString.fromText(name),
		Rect: rect,
		F: 4,
		P: page.ref,
	});
	const ref = doc.context.register(widget);
	page.node.addAnnot(ref);
	const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
	acroForm.lookup(PDFName.of('Fields'), PDFArray).push(ref);
}

async function makeForm(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const first = doc.addPage([600, 800]);
	const second = doc.addPage([600, 800]);
	second.setRotation(degrees(90));
	const form = doc.getForm();

	const email = form.createTextField('contact.email');
	email.addToPage(first, { x: 50, y: 600, width: 200, height: 20 });
	const name = form.createTextField('contact.name');
	name.addToPage(first, { x: 50, y: 700, width: 200, height: 20 });
	name.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText('Full name'));
	name.setText('Old name');
	const zip = form.createTextField('zip');
	zip.setMaxLength(5);
	zip.addToPage(first, { x: 300, y: 700, width: 80, height: 20 });

	const agree = form.createCheckBox('agree');
	agree.addToPage(first, { x: 50, y: 500, width: 15, height: 15 });
	const size = form.createRadioGroup('size');
	size.addOptionToPage('S', first, { x: 50, y: 450, width: 15, height: 15 });
	size.addOptionToPage('L', first, { x: 80, y: 450, width: 15, height: 15 });
	const color = form.createDropdown('color');
	color.setOptions(['Red', 'Green']);
	color.addToPage(first, { x: 50, y: 400, width: 100, height: 20 });
	const extras = form.createOptionList('extras');
	extras.setOptions(['Wifi', 'Parking', 'Breakfast']);
	extras.enableMultiselect();
	extras.addToPage(first, { x: 50, y: 300, width: 100, height: 60 });

	const notes = form.createTextField('notes');
	// Upright on the turned page: the widget's /MK /R turns its appearance with a /Matrix.
	notes.addToPage(second, { x: 100, y: 100, width: 50, height: 200, rotate: degrees(90) });
	notes.setFontSize(12);
	addSignatureField(doc, second, 'signature', [400, 100, 500, 140]);
	return doc.save();
}

const byName = (fields: FormField[]) => Object.fromEntries(fields.map((f) => [f.name, f]));

describe('readForm', () => {
	it('lists fields in reading order with their kinds, labels and values', async () => {
		const { fields, xfa, skipped } = readForm(await PDFDocument.load(await makeForm()));
		expect(xfa).toBe(false);
		expect(skipped).toBe(0);
		expect(fields.map((f) => f.name)).toEqual([
			'contact.name',
			'zip',
			'contact.email',
			'agree',
			'size',
			'color',
			'extras',
			'notes',
			'signature',
		]);
		const f = byName(fields);
		expect(f['contact.name']).toMatchObject({ kind: 'text', label: 'Full name', value: 'Old name' });
		expect(f['contact.email']).toMatchObject({ kind: 'text', label: 'email', value: '' });
		expect(f['zip']).toMatchObject({ maxLength: 5 });
		expect(f['agree']).toMatchObject({ kind: 'checkbox', value: false });
		expect(f['size']).toMatchObject({ kind: 'radio', options: ['S', 'L'], value: '' });
		// Each radio button's widget index is the index of its option.
		expect(f['size']!.boxes.map((b) => [b.widget, Math.round(b.x * 600)])).toEqual([
			[0, 50],
			[1, 80],
		]);
		expect(f['color']).toMatchObject({ kind: 'dropdown', options: ['Red', 'Green'], editable: false });
		expect(f['extras']).toMatchObject({ kind: 'list', multiple: true, value: [] });
		expect(f['signature']).toMatchObject({ kind: 'signature' });
	});

	it('locates widgets on the page as displayed', async () => {
		const { fields } = readForm(await PDFDocument.load(await makeForm()));
		const f = byName(fields);
		const name = f['contact.name']!.boxes[0]!;
		expect(name.page).toBe(0);
		expect(name.x).toBeCloseTo(50 / 600);
		expect(name.y).toBeCloseTo((800 - 720) / 800);
		expect(name.width).toBeCloseTo(200 / 600);
		// The second page is turned 90° clockwise: 800 × 600 as displayed.
		const signature = f['signature']!.boxes[0]!;
		expect(signature.page).toBe(1);
		expect(signature.x).toBeCloseTo(100 / 800);
		expect(signature.y).toBeCloseTo(400 / 600);
		expect(signature.width).toBeCloseTo(40 / 800);
		expect(signature.height).toBeCloseTo(100 / 600);
	});

	it('returns no fields for a PDF without a form', async () => {
		const doc = await PDFDocument.create();
		doc.addPage();
		expect(readForm(await PDFDocument.load(await doc.save()))).toEqual({
			fields: [],
			xfa: false,
			skipped: 0,
		});
	});
});

describe('filling', () => {
	it('keeps only changed values', async () => {
		const { fields } = readForm(await PDFDocument.load(await makeForm()));
		expect(
			changedValues(fields, {
				'contact.name': 'Old name',
				'contact.email': 'a@b.c',
				agree: false,
				extras: [],
				size: 'L',
				signature: 'x',
			}),
		).toEqual({ 'contact.email': 'a@b.c', size: 'L' });
	});

	it('fills in every kind of field', async () => {
		const out = await fillAndSign(await makeForm(), {
			values: {
				'contact.name': 'Ada Lovelace',
				agree: true,
				size: 'L',
				color: 'Green',
				extras: ['Wifi', 'Breakfast'],
			},
			placements: [],
			flatten: false,
		});
		const { fields } = readForm(await PDFDocument.load(out));
		const f = byName(fields);
		expect(f['contact.name']!.kind === 'text' && f['contact.name']!.value).toBe('Ada Lovelace');
		expect(f['agree']).toMatchObject({ value: true });
		expect(f['size']).toMatchObject({ value: 'L' });
		expect(f['color']).toMatchObject({ value: 'Green' });
		expect(f['extras']).toMatchObject({ value: ['Wifi', 'Breakfast'] });
	});

	it('explains values that cannot be used', async () => {
		const bytes = await makeForm();
		const fill = (values: Record<string, string>) =>
			fillAndSign(bytes, { values, placements: [], flatten: false });
		await expect(fill({ zip: '1234567' })).rejects.toThrow('“zip” takes at most 5 characters.');
		await expect(fill({ 'contact.name': '王小明' })).rejects.toThrow(/^“Full name” has characters/);
		await expect(fill({ color: 'Blue' })).rejects.toThrow('“color” has no option “Blue”.');
	});

	it('flattens the form into the page content', async () => {
		const out = await fillAndSign(await makeForm(), {
			values: { 'contact.name': 'Ada Lovelace', notes: 'Turned page' },
			placements: [],
			flatten: true,
		});
		const doc = await PDFDocument.load(out);
		expect(doc.catalog.has(PDFName.of('AcroForm'))).toBe(false);
		for (const page of doc.getPages()) expect(page.node.Annots()?.size() ?? 0).toBe(0);
		// pdf.js only reports page content as text, so the values are now part of the pages.
		const [first, second] = await viewPages(out);
		expect(first!.items.map((i) => i.str)).toContain('Ada Lovelace');
		const note = second!.items.find((i) => i.str === 'Turned page')!;
		expect(note.angle).toBe(0);
	});

	it('removes the XFA copy of a form when filling it', async () => {
		const doc = await PDFDocument.load(await makeForm());
		doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('XFA'), doc.context.obj([]));
		const bytes = await doc.save();
		expect(readForm(await PDFDocument.load(bytes)).xfa).toBe(true);
		const out = await fillAndSign(bytes, { values: { zip: '12345' }, placements: [], flatten: false });
		expect(readForm(await PDFDocument.load(out)).xfa).toBe(false);
	});
});

describe('placements', () => {
	it('draws text upright where it was placed, also on turned pages', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([600, 800]);
		doc.addPage([600, 800]).setRotation(degrees(270));
		const placements: Placement[] = [
			{
				kind: 'text',
				text: '14 Dec 2026',
				color: '#000000',
				page: 0,
				x: 0.1,
				y: 0.5,
				width: 0.2,
				height: 0.025,
			},
			{ kind: 'text', text: 'Approved', color: '#1d4ed8', page: 1, x: 0.5, y: 0.1, width: 0.2, height: 0.04 },
		];
		const out = await fillAndSign(await doc.save(), { values: {}, placements, flatten: false });
		const [a, b] = await viewPages(out);
		expect(a!.items[0]).toMatchObject({ str: '14 Dec 2026', angle: 0, x: 60, size: 15 });
		expect(a!.items[0]!.y).toBeCloseTo(800 - 0.525 * 800 + 0.24 * 20);
		expect([b!.width, b!.height]).toEqual([800, 600]);
		expect(b!.items[0]).toMatchObject({ str: 'Approved', angle: 0, x: 400, size: 18 });
	});

	it('embeds a signature image once and draws it on each page it is placed on', async () => {
		const doc = await PDFDocument.create();
		doc.addPage([600, 800]);
		doc.addPage([600, 800]).setRotation(degrees(90));
		const image = png();
		const box = { x: 0.5, y: 0.8, width: 0.3, height: 0.05 };
		const out = await fillAndSign(await doc.save(), {
			values: {},
			placements: [
				{ kind: 'image', png: image, page: 0, ...box },
				{ kind: 'image', png: image, page: 1, ...box },
			],
			flatten: false,
		});
		const saved = await PDFDocument.load(out);
		const images = saved.context
			.enumerateIndirectObjects()
			.filter(
				([, obj]) =>
					'dict' in obj && (obj as { dict: PDFDict }).dict.get(PDFName.of('Subtype')) === PDFName.of('Image'),
			);
		// The PNG's colour and its transparency mask.
		expect(images).toHaveLength(2);
		for (const page of saved.getPages()) {
			const xobjects = page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
			expect(xobjects.keys()).toHaveLength(1);
		}
	});

	it('finds an empty signature field and fits a signature inside it', async () => {
		const { fields } = readForm(await PDFDocument.load(await makeForm()));
		const box = freeSignatureBox(fields, [])!;
		expect(box.page).toBe(1);
		const fitted = fitInBox(box, 4, { width: 800, height: 600 });
		expect(fitted.width * 800).toBeCloseTo(40);
		expect(fitted.height * 600).toBeCloseTo(10);
		expect(fitted.x + fitted.width / 2).toBeCloseTo(box.x + box.width / 2);
		expect(fitted.y + fitted.height / 2).toBeCloseTo(box.y + box.height / 2);
		const placed: Placement = { kind: 'image', png: png(), page: 1, ...fitted };
		expect(isSigned(box, [placed])).toBe(true);
		expect(freeSignatureBox(fields, [placed])).toBeUndefined();
		// Text over the field, or a signature on another page, doesn't sign it.
		const text: Placement = { kind: 'text', text: 'x', color: '#000', page: 1, ...fitted };
		expect(isSigned(box, [text, { ...placed, page: 0 }])).toBe(false);
	});

	it('describes what will be saved', () => {
		const sig: Placement = { kind: 'image', png: new Uint8Array(), page: 0, x: 0, y: 0, width: 1, height: 1 };
		const text: Placement = {
			kind: 'text',
			text: 'x',
			color: '#000',
			page: 0,
			x: 0,
			y: 0,
			width: 1,
			height: 1,
		};
		expect(describeChanges(0, [], false, true)).toMatch(/^Nothing to save/);
		expect(describeChanges(3, [], false, true)).toBe('Fills 3 fields.');
		expect(describeChanges(1, [sig, sig, text], true, true)).toBe(
			'Fills 1 field, adds 2 signatures and 1 text and flattens the form.',
		);
		expect(describeChanges(0, [sig], true, false)).toBe('Adds 1 signature.');
	});
});
