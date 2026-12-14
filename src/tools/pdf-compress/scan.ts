/**
 * Find how large each image is drawn: walk the page content streams (and the
 * forms and annotation appearances they draw), tracking the transformation
 * matrix, and record the size of every image they paint. Pure — works in the
 * browser and in Node tests.
 */
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFName,
	PDFNumber,
	PDFRawStream,
	PDFRef,
	PDFStream,
} from 'pdf-lib';
import type { PDFContext, PDFDocument, PDFObject } from 'pdf-lib';
import { appearanceMatrix } from '~/lib/pdf-annotations';

export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** Forms inside forms deeper than this are ignored (real files rarely go past 3 or 4). */
const MAX_DEPTH = 16;

/** The product m × n: first apply m, then n. */
export function multiply(m: Matrix, n: Matrix): Matrix {
	return [
		m[0] * n[0] + m[1] * n[2],
		m[0] * n[1] + m[1] * n[3],
		m[2] * n[0] + m[3] * n[2],
		m[2] * n[1] + m[3] * n[3],
		m[4] * n[0] + m[5] * n[2] + n[4],
		m[4] * n[1] + m[5] * n[3] + n[5],
	];
}

/** Largest size an image is drawn at, in points, along its own width and height. */
export interface DrawnSize {
	width: number;
	height: number;
}

// ----- Content stream tokens -----

const enum Byte {
	Tab = 9,
	LineFeed = 10,
	FormFeed = 12,
	Return = 13,
	Space = 32,
	Percent = 37,
	OpenParen = 40,
	CloseParen = 41,
	Slash = 47,
	Less = 60,
	Greater = 62,
	OpenBracket = 91,
	Backslash = 92,
	CloseBracket = 93,
	OpenBrace = 123,
	CloseBrace = 125,
	E = 69,
	I = 73,
}

const isSpace = (b: number | undefined) =>
	b === Byte.Space ||
	b === Byte.LineFeed ||
	b === Byte.Return ||
	b === Byte.Tab ||
	b === Byte.FormFeed ||
	b === 0;
const isDelimiter = (b: number) =>
	b === Byte.OpenParen ||
	b === Byte.CloseParen ||
	b === Byte.Less ||
	b === Byte.Greater ||
	b === Byte.OpenBracket ||
	b === Byte.CloseBracket ||
	b === Byte.OpenBrace ||
	b === Byte.CloseBrace ||
	b === Byte.Slash ||
	b === Byte.Percent;

/** An operand: a number, a name (as `/Name`), or `null` for anything this scan doesn't need. */
type Operand = number | string | null;

/**
 * Call `onOperator` for each operator in a content stream, with its operands.
 * Strings, arrays, dictionaries, comments and inline image data are skipped
 * correctly, so bytes inside them are never mistaken for operators.
 */
export function readOperators(
	bytes: Uint8Array,
	onOperator: (op: string, operands: Operand[]) => void,
): void {
	const n = bytes.length;
	let i = 0;
	let operands: Operand[] = [];
	const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
	while (i < n) {
		const b = bytes[i]!;
		if (isSpace(b)) {
			i++;
		} else if (b === Byte.Percent) {
			while (i < n && bytes[i] !== Byte.LineFeed && bytes[i] !== Byte.Return) i++;
		} else if (b === Byte.OpenParen) {
			// Literal string: balanced parentheses, backslash escapes.
			let depth = 0;
			for (; i < n; i++) {
				const c = bytes[i];
				if (c === Byte.Backslash) i++;
				else if (c === Byte.OpenParen) depth++;
				else if (c === Byte.CloseParen && --depth === 0) break;
			}
			i++;
			operands.push(null);
		} else if (b === Byte.Less && bytes[i + 1] !== Byte.Less) {
			// Hex string.
			while (i < n && bytes[i] !== Byte.Greater) i++;
			i++;
			operands.push(null);
		} else if (b === Byte.Slash) {
			const start = i++;
			while (i < n && !isSpace(bytes[i]) && !isDelimiter(bytes[i]!)) i++;
			operands.push(text(start, i));
		} else if (isDelimiter(b)) {
			// [ ] << >> { }: array and dictionary marks (their contents are read as operands).
			i += (b === Byte.Less || b === Byte.Greater) && bytes[i + 1] === b ? 2 : 1;
			operands.push(null);
		} else {
			const start = i;
			while (i < n && !isSpace(bytes[i]) && !isDelimiter(bytes[i]!)) i++;
			const word = text(start, i);
			const number = Number(word);
			if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) && Number.isFinite(number)) {
				operands.push(number);
			} else if (word === 'true' || word === 'false' || word === 'null') {
				operands.push(null);
			} else if (word === 'ID') {
				// Inline image data: skip to the EI that ends it (whitespace, EI, whitespace or end).
				i++;
				while (
					i < n &&
					!(
						isSpace(bytes[i - 1]) &&
						bytes[i] === Byte.E &&
						bytes[i + 1] === Byte.I &&
						(i + 2 >= n || isSpace(bytes[i + 2]))
					)
				)
					i++;
				i += 2;
				operands = [];
			} else {
				onOperator(word, operands);
				operands = [];
			}
		}
	}
}

// ----- Walking pages -----

/** A stream's decoded bytes, or undefined if its filters can't be decoded here. */
export function streamBytes(stream: PDFObject | undefined): Uint8Array | undefined {
	if (stream instanceof PDFRawStream) {
		try {
			return decodePDFRawStream(stream).decode();
		} catch {
			return undefined;
		}
	}
	if (stream instanceof PDFStream) {
		const source = stream as PDFStream & { getUnencodedContents?: () => Uint8Array };
		return source.getUnencodedContents?.();
	}
	return undefined;
}

function numbersOf(value: PDFObject | undefined, length: number): number[] | undefined {
	if (!(value instanceof PDFArray) || value.size() !== length) return undefined;
	const out = value.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN));
	return out.every(Number.isFinite) ? out : undefined;
}

const matrixOf = (value: PDFObject | undefined) => numbersOf(value, 6) as Matrix | undefined;

/**
 * How large each image is drawn, keyed by its object reference ("12 0 R"):
 * the largest size along each of its sides over every place it appears.
 * Images used only in ways this scan doesn't follow (patterns, Type 3 fonts,
 * soft masks) are missing from the map.
 */
export function drawnSizes(doc: PDFDocument): Map<string, DrawnSize> {
	const context = doc.context;
	const sizes = new Map<string, DrawnSize>();
	const record = (ref: PDFRef, ctm: Matrix) => {
		const width = Math.hypot(ctm[0], ctm[1]);
		const height = Math.hypot(ctm[2], ctm[3]);
		const old = sizes.get(ref.tag);
		sizes.set(ref.tag, {
			width: Math.max(width, old?.width ?? 0),
			height: Math.max(height, old?.height ?? 0),
		});
	};

	const walk = (bytes: Uint8Array, resources: PDFDict | undefined, start: Matrix, open: Set<string>) => {
		const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
		let ctm = start;
		const stack: Matrix[] = [];
		readOperators(bytes, (op, operands) => {
			if (op === 'q') stack.push(ctm);
			else if (op === 'Q') ctm = stack.pop() ?? ctm;
			else if (op === 'cm' && operands.length >= 6) {
				const m = operands.slice(-6);
				if (m.every((v) => typeof v === 'number')) ctm = multiply(m as Matrix, ctm);
			} else if (op === 'Do' && xobjects) {
				const name = operands.at(-1);
				const value = typeof name === 'string' ? xobjects.get(PDFName.of(name.slice(1))) : undefined;
				if (value instanceof PDFRef) drawXObject(value, ctm, resources, open);
			}
		});
	};

	const drawXObject = (ref: PDFRef, ctm: Matrix, parent: PDFDict | undefined, open: Set<string>) => {
		const stream = context.lookup(ref);
		if (!(stream instanceof PDFStream)) return;
		const subtype = stream.dict.lookup(PDFName.of('Subtype'));
		if (subtype === PDFName.of('Image')) record(ref, ctm);
		else if (subtype === PDFName.of('Form')) drawForm(stream, ref.tag, ctm, parent, open);
	};

	const drawForm = (
		stream: PDFStream,
		tag: string,
		ctm: Matrix,
		parent: PDFDict | undefined,
		open: Set<string>,
	) => {
		if (open.has(tag) || open.size >= MAX_DEPTH) return;
		const bytes = streamBytes(stream);
		if (!bytes) return;
		const matrix = matrixOf(stream.dict.lookup(PDFName.of('Matrix'))) ?? IDENTITY;
		// A form without resources of its own uses its parent's (allowed by PDF 1.1, still seen).
		const resources = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? parent;
		open.add(tag);
		walk(bytes, resources, multiply(matrix, ctm), open);
		open.delete(tag);
	};

	for (const page of doc.getPages()) {
		const node = page.node;
		const unit = node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
		const base: Matrix = [unit, 0, 0, unit, 0, 0];
		const resources = node.Resources();
		const contents = node.Contents();
		const parts = contents instanceof PDFArray ? contents.asArray() : [contents];
		const chunks = parts.map((part) => streamBytes(context.lookup(part as PDFObject)) ?? new Uint8Array());
		// Content split over several streams is one sequence of operators.
		const joined = new Uint8Array(chunks.reduce((sum, c) => sum + c.length + 1, 0));
		let offset = 0;
		for (const chunk of chunks) {
			joined.set(chunk, offset);
			joined[offset + chunk.length] = Byte.LineFeed;
			offset += chunk.length + 1;
		}
		walk(joined, resources, base, new Set());
		for (const annot of node.Annots()?.asArray() ?? []) annotation(context, annot, base, drawForm);
	}
	return sizes;
}

/** Follow an annotation's normal appearance (every state of it), placed in its rectangle. */
function annotation(
	context: PDFContext,
	value: PDFObject,
	base: Matrix,
	drawForm: (
		stream: PDFStream,
		tag: string,
		ctm: Matrix,
		parent: PDFDict | undefined,
		open: Set<string>,
	) => void,
): void {
	const annot = context.lookup(value);
	if (!(annot instanceof PDFDict)) return;
	const rect = numbersOf(annot.lookup(PDFName.of('Rect')), 4);
	const normal = annot.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'));
	if (!rect || !normal) return;
	// The normal appearance is one stream, or a dictionary of them by state (on/off).
	const refs: PDFRef[] = [];
	const ap = annot.lookupMaybe(PDFName.of('AP'), PDFDict)!.get(PDFName.of('N'));
	if (normal instanceof PDFStream && ap instanceof PDFRef) refs.push(ap);
	else if (normal instanceof PDFDict)
		for (const [, state] of normal.entries()) if (state instanceof PDFRef) refs.push(state);
	for (const ref of refs) {
		const stream = context.lookup(ref);
		if (!(stream instanceof PDFStream)) continue;
		const bbox = numbersOf(stream.dict.lookup(PDFName.of('BBox')), 4);
		const matrix = matrixOf(stream.dict.lookup(PDFName.of('Matrix'))) ?? IDENTITY;
		const placed = bbox && appearanceMatrix(rect, bbox, matrix);
		// drawForm applies the form's own matrix, then this placement.
		if (placed) drawForm(stream, ref.tag, multiply(placed, base), undefined, new Set());
	}
}
