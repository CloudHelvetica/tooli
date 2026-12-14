/**
 * Fill & Sign: read a PDF's form fields, fill them in, optionally flatten the
 * form, and draw signatures and text on pages. Pure: works on bytes, no DOM.
 */
import {
	PDFCheckBox,
	PDFDict,
	PDFDropdown,
	PDFHexString,
	PDFName,
	PDFOptionList,
	PDFRadioGroup,
	PDFSignature,
	PDFString,
	PDFTextField,
	StandardFonts,
	type PDFDocument,
	type PDFField,
	type PDFForm,
	type PDFImage,
	type PDFPage,
} from 'pdf-lib';
import { annotationPages, bakeAppearance } from '~/lib/pdf-annotations';
import { loadPdf, pruneUnreachable } from '~/lib/pdf';
import {
	assertDrawable,
	drawViewImage,
	drawViewText,
	hexColor,
	pageFrame,
	rectToPageBox,
	viewSize,
	type PageBox,
} from '~/lib/pdf-stamp';

/** Where a field's widget is: a page (0-based) and a box on it as displayed. */
export interface FieldBox extends PageBox {
	page: number;
	/** Which of the field's widgets this is; for radio buttons, the index of its option. */
	widget: number;
}

interface FieldBase {
	/** Fully qualified name: unique in the form. */
	name: string;
	/** What to show the user: the field's tooltip, or the last part of its name. */
	label: string;
	readOnly: boolean;
	required: boolean;
	/** Each widget's position, in page order. */
	boxes: FieldBox[];
}

export type FormField =
	| (FieldBase & { kind: 'text'; value: string; multiline: boolean; maxLength?: number })
	| (FieldBase & { kind: 'checkbox'; value: boolean })
	| (FieldBase & { kind: 'radio'; value: string; options: string[] })
	| (FieldBase & { kind: 'dropdown'; value: string; options: string[]; editable: boolean })
	| (FieldBase & { kind: 'list'; value: string[]; options: string[]; multiple: boolean })
	| (FieldBase & { kind: 'signature' });

export type FieldValue = string | boolean | string[];

export interface FormInfo {
	fields: FormField[];
	/** The form also has an XFA version (Adobe's dynamic forms), which other viewers ignore. */
	xfa: boolean;
	/** Push buttons and fields pdf-lib can't read, which are left alone. */
	skipped: number;
}

function acroForm(doc: PDFDocument): PDFDict | undefined {
	const dict = doc.catalog.lookup(PDFName.of('AcroForm'));
	return dict instanceof PDFDict ? dict : undefined;
}

/**
 * The document's form. pdf-lib drops a form's XFA version (Adobe's dynamic
 * forms) when asked for it, with a console warning: do it quietly instead.
 */
function openForm(doc: PDFDocument): PDFForm {
	acroForm(doc)?.delete(PDFName.of('XFA'));
	return doc.getForm();
}

function tooltip(field: PDFField): string {
	const value = field.acroField.dict.lookup(PDFName.of('TU'));
	return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText().trim() : '';
}

/** Every widget's page and box. */
function widgetBoxes(doc: PDFDocument, field: PDFField, pageOf: Map<string, PDFPage>): FieldBox[] {
	const pages = doc.getPages();
	const boxes: FieldBox[] = [];
	for (const [index, widget] of field.acroField.getWidgets().entries()) {
		const ref = doc.context.getObjectRef(widget.dict);
		const byP = pages.find((p) => p.ref === widget.P());
		const page = byP ?? (ref ? pageOf.get(ref.tag) : undefined);
		if (!page) continue;
		const { x, y, width, height } = widget.getRectangle();
		boxes.push({
			page: pages.indexOf(page),
			widget: index,
			...rectToPageBox(pageFrame(page), [x, y, x + width, y + height]),
		});
	}
	return boxes.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
}

function describeField(field: PDFField, base: FieldBase): FormField | undefined {
	if (field instanceof PDFTextField) {
		return {
			...base,
			kind: 'text',
			value: field.getText() ?? '',
			multiline: field.isMultiline(),
			maxLength: field.getMaxLength(),
		};
	}
	if (field instanceof PDFCheckBox) return { ...base, kind: 'checkbox', value: field.isChecked() };
	if (field instanceof PDFRadioGroup)
		return { ...base, kind: 'radio', value: field.getSelected() ?? '', options: field.getOptions() };
	if (field instanceof PDFDropdown) {
		return {
			...base,
			kind: 'dropdown',
			value: field.getSelected()[0] ?? '',
			options: field.getOptions(),
			editable: field.isEditable(),
		};
	}
	if (field instanceof PDFOptionList) {
		return {
			...base,
			kind: 'list',
			value: field.getSelected(),
			options: field.getOptions(),
			multiple: field.isMultiselect(),
		};
	}
	if (field instanceof PDFSignature) return { ...base, kind: 'signature' };
	return undefined;
}

/**
 * The fields of a PDF's form, in reading order (by page, then top to bottom).
 * Drops the form's XFA version from `doc`: read from a copy you won't save.
 */
export function readForm(doc: PDFDocument): FormInfo {
	const dict = acroForm(doc);
	if (!dict) return { fields: [], xfa: false, skipped: 0 };
	const xfa = dict.has(PDFName.of('XFA'));
	let all: PDFField[];
	try {
		all = openForm(doc).getFields();
	} catch {
		throw new Error("This PDF's form is damaged, so its fields can't be read.");
	}
	const pageOf = annotationPages(doc);
	const fields: FormField[] = [];
	let skipped = 0;
	for (const field of all) {
		try {
			const name = field.getName();
			const base: FieldBase = {
				name,
				label: tooltip(field) || name.split('.').pop() || name,
				readOnly: field.isReadOnly(),
				required: field.isRequired(),
				boxes: widgetBoxes(doc, field, pageOf),
			};
			const info = describeField(field, base);
			if (info) fields.push(info);
			else skipped++;
		} catch {
			skipped++;
		}
	}
	const position = (f: FormField) => f.boxes[0] ?? { page: Infinity, y: 0, x: 0 };
	fields.sort((a, b) => {
		const [p, q] = [position(a), position(b)];
		return p.page - q.page || p.y - q.y || p.x - q.x;
	});
	return { fields, xfa, skipped };
}

/** The values in `values` that differ from the fields' current ones. */
export function changedValues(
	fields: FormField[],
	values: Record<string, FieldValue>,
): Record<string, FieldValue> {
	const out: Record<string, FieldValue> = {};
	for (const field of fields) {
		if (field.kind === 'signature' || field.readOnly || !Object.hasOwn(values, field.name)) continue;
		const value = values[field.name]!;
		const same = Array.isArray(value)
			? JSON.stringify(value) === JSON.stringify(field.value)
			: value === field.value;
		if (!same) out[field.name] = value;
	}
	return out;
}

/** Put `values` into the form, with readable errors naming the field. */
function applyValues(form: PDFForm, values: Record<string, FieldValue>): void {
	const font = form.getDefaultFont();
	for (const [name, value] of Object.entries(values)) {
		const field = form.getFieldMaybe(name);
		if (!field || field.isReadOnly()) continue;
		const label = `“${tooltip(field) || name.split('.').pop() || name}”`;
		if (field instanceof PDFTextField) {
			const text = String(value);
			const max = field.getMaxLength();
			if (max !== undefined && text.length > max)
				throw new Error(`${label} takes at most ${max} character${max === 1 ? '' : 's'}.`);
			assertDrawable(font, text.replace(/\r?\n/g, ''), label);
			field.setText(text || undefined);
		} else if (field instanceof PDFCheckBox) {
			if (value) field.check();
			else field.uncheck();
		} else if (field instanceof PDFRadioGroup) {
			if (!value) field.clear();
			else if (field.getOptions().includes(String(value))) field.select(String(value));
			else throw new Error(`${label} has no option “${value}”.`);
		} else if (field instanceof PDFDropdown) {
			const text = String(value);
			if (!text) field.clear();
			else {
				if (!field.isEditable() && !field.getOptions().includes(text))
					throw new Error(`${label} has no option “${text}”.`);
				assertDrawable(font, text, label);
				field.select(text);
			}
		} else if (field instanceof PDFOptionList) {
			const list = (Array.isArray(value) ? value : [String(value)]).filter(Boolean);
			const options = field.getOptions();
			const bad = list.find((v) => !options.includes(v));
			if (bad !== undefined) throw new Error(`${label} has no option “${bad}”.`);
			if (list.length) field.select(list);
			else field.clear();
		}
	}
}

/**
 * Make every field part of its page: draw each widget's appearance into the
 * page content, then remove the widgets and the form. Hidden widgets and ones
 * with nothing to show are just removed.
 */
export function flattenForm(doc: PDFDocument, form: PDFForm): void {
	form.updateFieldAppearances();
	const pages = doc.getPages();
	const pageOf = annotationPages(doc);
	for (const field of form.getFields()) {
		for (const widget of field.acroField.getWidgets()) {
			const ref = doc.context.getObjectRef(widget.dict);
			const page = pages.find((p) => p.ref === widget.P()) ?? (ref ? pageOf.get(ref.tag) : undefined);
			if (!page) continue;
			bakeAppearance(doc, page, widget.dict);
			if (ref) page.node.removeAnnot(ref);
		}
	}
	doc.catalog.delete(PDFName.of('AcroForm'));
	// The fields, widgets and their old appearances are now unreferenced.
	pruneUnreachable(doc.context);
}

interface PlacementBase extends PageBox {
	/** 0-based page. */
	page: number;
}

/** Something to draw on a page: a signature image (PNG) or a line of text. */
export type Placement =
	| (PlacementBase & { kind: 'image'; png: Uint8Array })
	| (PlacementBase & { kind: 'text'; text: string; color: string });

/**
 * A text placement's font size and baseline, as shares of its box height. They
 * match how a browser lays out text with `font-size: 75%` and `line-height: 100%`
 * of the box, so the text lands where the page preview showed it.
 */
export const TEXT_SCALE = 0.75;
export const TEXT_BASELINE = 0.24;

async function drawPlacements(doc: PDFDocument, placements: Placement[]): Promise<void> {
	if (!placements.length) return;
	const images = new Map<Uint8Array, PDFImage>();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const pageCount = doc.getPageCount();
	for (const item of placements) {
		if (!Number.isInteger(item.page) || item.page < 0 || item.page >= pageCount) continue;
		const page = doc.getPage(item.page);
		const frame = pageFrame(page);
		const view = viewSize(frame);
		const width = item.width * view.width;
		const height = item.height * view.height;
		const left = item.x * view.width;
		const bottom = view.height - (item.y + item.height) * view.height;
		if (item.kind === 'image') {
			let image = images.get(item.png);
			if (!image) {
				image = await doc.embedPng(item.png);
				images.set(item.png, image);
			}
			drawViewImage(page, frame, image, left, bottom, width, height);
		} else {
			const text = item.text.trim();
			if (!text) continue;
			assertDrawable(font, text, `The text “${text}”`);
			drawViewText(page, frame, text, left, bottom + height * TEXT_BASELINE, {
				font,
				size: height * TEXT_SCALE,
				color: hexColor(item.color),
			});
		}
	}
}

export interface FillSignOptions {
	/** New field values by field name (only the changed ones are needed). */
	values: Record<string, FieldValue>;
	placements: Placement[];
	/** Make the form part of the pages, so it can't be edited any more. */
	flatten: boolean;
}

/** Fill in the form, draw the placements and save. Everything else in the document is kept. */
export async function fillAndSign(bytes: Uint8Array, options: FillSignOptions): Promise<Uint8Array> {
	const doc = await loadPdf(bytes);
	const filling = Object.keys(options.values).length > 0;
	let flattened = false;
	if (acroForm(doc) && (filling || options.flatten)) {
		// This also drops the XFA version of the form, which viewers that understand
		// it would otherwise show, with its old values, instead of the filled-in fields.
		const form = openForm(doc);
		applyValues(form, options.values);
		if (options.flatten) {
			flattenForm(doc, form);
			flattened = true;
		}
	}
	await drawPlacements(doc, options.placements);
	// pdf-lib would otherwise refresh the appearances of the form it remembers, which is gone once flattened.
	return doc.save({ updateFieldAppearances: !flattened });
}

/** e.g. "Fills 3 fields and adds 2 signatures and 1 text; flattens the form." */
export function describeChanges(
	changed: number,
	placements: Placement[],
	flatten: boolean,
	hasFields: boolean,
): string {
	const parts: string[] = [];
	if (changed) parts.push(`fills ${changed} field${changed === 1 ? '' : 's'}`);
	const images = placements.filter((p) => p.kind === 'image').length;
	const texts = placements.length - images;
	const adds: string[] = [];
	if (images) adds.push(`${images} signature${images === 1 ? '' : 's'}`);
	if (texts) adds.push(`${texts} text${texts === 1 ? '' : 's'}`);
	if (adds.length) parts.push(`adds ${adds.join(' and ')}`);
	if (flatten && hasFields) parts.push('flattens the form');
	if (!parts.length) return 'Nothing to save yet: fill in a field or place a signature.';
	const sentence = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;
	return `${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`;
}

/** Whether a signature image has been placed over `box`. */
export function isSigned(box: FieldBox, placements: Placement[]): boolean {
	return placements.some(
		(p) =>
			p.kind === 'image' &&
			p.page === box.page &&
			p.x < box.x + box.width &&
			p.x + p.width > box.x &&
			p.y < box.y + box.height &&
			p.y + p.height > box.y,
	);
}

/** The first signature field not yet covered by a placed image, if any. */
export function freeSignatureBox(fields: FormField[], placements: Placement[]): FieldBox | undefined {
	for (const field of fields) {
		if (field.kind !== 'signature') continue;
		const box = field.boxes.find((b) => !isSigned(b, placements));
		if (box) return box;
	}
	return undefined;
}

/**
 * Fit an image with proportions `aspect` (width / height, in points) inside
 * `box` on a page of `view` size, centred. Returns a box in page fractions.
 */
export function fitInBox(box: PageBox, aspect: number, view: { width: number; height: number }): PageBox {
	const boxWidth = box.width * view.width;
	const boxHeight = box.height * view.height;
	let width = boxWidth;
	let height = width / aspect;
	if (height > boxHeight) {
		height = boxHeight;
		width = height * aspect;
	}
	return {
		x: box.x + (box.width - width / view.width) / 2,
		y: box.y + (box.height - height / view.height) / 2,
		width: width / view.width,
		height: height / view.height,
	};
}
