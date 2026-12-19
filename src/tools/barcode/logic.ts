/**
 * Barcode encoders. Each returns a run of modules (true = bar) plus the text printed under it.
 * Quiet zones are added by the renderer.
 */

export type Symbology = 'ean13' | 'upca' | 'ean8' | 'code128' | 'code39';

export interface Barcode {
	modules: boolean[];
	/** Human-readable text, with any check digit filled in. */
	text: string;
	/** For EAN/UPC: module indices of guard bars, which are drawn longer. */
	guards: Set<number>;
	/** Quiet zone in modules on each side. */
	quiet: number;
}

function bits(pattern: string): boolean[] {
	return [...pattern].map((c) => c === '1');
}

// ---------- EAN / UPC ----------

const L = [
	'0001101',
	'0011001',
	'0010011',
	'0111101',
	'0100011',
	'0110001',
	'0101111',
	'0111011',
	'0110111',
	'0001011',
];
const G = L.map((p) =>
	[...p]
		.map((c) => (c === '1' ? '0' : '1'))
		.reverse()
		.join(''),
);
const R = L.map((p) => [...p].map((c) => (c === '1' ? '0' : '1')).join(''));
const PARITY = [
	'LLLLLL',
	'LLGLGG',
	'LLGGLG',
	'LLGGGL',
	'LGLLGG',
	'LGGLLG',
	'LGGGLL',
	'LGLGLG',
	'LGLGGL',
	'LGGLGL',
];

/** GS1 mod-10 check digit for the digits given (without the check digit). */
export function gs1CheckDigit(digits: string): number {
	let sum = 0;
	for (let i = 0; i < digits.length; i++) {
		const d = Number(digits[digits.length - 1 - i]);
		sum += i % 2 === 0 ? d * 3 : d;
	}
	return (10 - (sum % 10)) % 10;
}

function withCheck(input: string, length: number, name: string): string {
	const d = input.replace(/[\s-]/g, '');
	if (!/^\d+$/.test(d)) throw new Error(`${name} barcodes hold digits only.`);
	if (d.length === length - 1) return d + gs1CheckDigit(d);
	if (d.length === length) {
		const expected = gs1CheckDigit(d.slice(0, -1));
		if (Number(d.at(-1)) !== expected)
			throw new Error(
				`The check digit should be ${expected}, not ${d.at(-1)}. Leave it off and it's added for you.`,
			);
		return d;
	}
	throw new Error(
		`${name} needs ${length - 1} digits (or ${length} with the check digit); this has ${d.length}.`,
	);
}

function eanBody(left: string[], right: string, guards: Set<number>): boolean[] {
	const out: string[] = [];
	const mark = (p: string) => {
		for (let i = 0; i < p.length; i++) guards.add(out.join('').length + i);
		out.push(p);
	};
	mark('101');
	out.push(...left);
	mark('01010');
	for (const d of right) out.push(R[Number(d)]);
	mark('101');
	return bits(out.join(''));
}

export function ean13(input: string): Barcode {
	const d = withCheck(input, 13, 'EAN-13');
	const parity = PARITY[Number(d[0])];
	const left = [...d.slice(1, 7)].map((c, i) => (parity[i] === 'L' ? L : G)[Number(c)]);
	const guards = new Set<number>();
	return { modules: eanBody(left, d.slice(7), guards), text: d, guards, quiet: 11 };
}

export function upcA(input: string): Barcode {
	const d = withCheck(input, 12, 'UPC-A');
	const left = [...d.slice(0, 6)].map((c) => L[Number(c)]);
	const guards = new Set<number>();
	const modules = eanBody(left, d.slice(6), guards);
	// UPC-A also extends the first and last digit's bars.
	for (let i = 3; i < 10; i++) guards.add(i);
	for (let i = 85; i < 92; i++) guards.add(i);
	return { modules, text: d, guards, quiet: 9 };
}

export function ean8(input: string): Barcode {
	const d = withCheck(input, 8, 'EAN-8');
	const left = [...d.slice(0, 4)].map((c) => L[Number(c)]);
	const guards = new Set<number>();
	return { modules: eanBody(left, d.slice(4), guards), text: d, guards, quiet: 7 };
}

// ---------- Code 128 ----------

const C128 = [
	'11011001100',
	'11001101100',
	'11001100110',
	'10010011000',
	'10010001100',
	'10001001100',
	'10011001000',
	'10011000100',
	'10001100100',
	'11001001000',
	'11001000100',
	'11000100100',
	'10110011100',
	'10011011100',
	'10011001110',
	'10111001100',
	'10011101100',
	'10011100110',
	'11001110010',
	'11001011100',
	'11001001110',
	'11011100100',
	'11001110100',
	'11101101110',
	'11101001100',
	'11100101100',
	'11100100110',
	'11101100100',
	'11100110100',
	'11100110010',
	'11011011000',
	'11011000110',
	'11000110110',
	'10100011000',
	'10001011000',
	'10001000110',
	'10110001000',
	'10001101000',
	'10001100010',
	'11010001000',
	'11000101000',
	'11000100010',
	'10110111000',
	'10110001110',
	'10001101110',
	'10111011000',
	'10111000110',
	'10001110110',
	'11101110110',
	'11010001110',
	'11000101110',
	'11011101000',
	'11011100010',
	'11011101110',
	'11101011000',
	'11101000110',
	'11100010110',
	'11101101000',
	'11101100010',
	'11100011010',
	'11101111010',
	'11001000010',
	'11110001010',
	'10100110000',
	'10100001100',
	'10010110000',
	'10010000110',
	'10000101100',
	'10000100110',
	'10110010000',
	'10110000100',
	'10011010000',
	'10011000010',
	'10000110100',
	'10000110010',
	'11000010010',
	'11001010000',
	'11110111010',
	'11000010100',
	'10001111010',
	'10100111100',
	'10010111100',
	'10010011110',
	'10111100100',
	'10011110100',
	'10011110010',
	'11110100100',
	'11110010100',
	'11110010010',
	'11011011110',
	'11011110110',
	'11110110110',
	'10101111000',
	'10100011110',
	'10001011110',
	'10111101000',
	'10111100010',
	'11110101000',
	'11110100010',
	'10111011110',
	'10111101110',
	'11101011110',
	'11110101110',
	'11010000100',
	'11010010000',
	'11010011100',
	'1100011101011',
];
const START_A = 103;
const START_B = 104;
const START_C = 105;
const CODE_A = 101;
const CODE_B = 100;
const CODE_C = 99;
const STOP = 106;

/** Code 128, switching to code set C for runs of digits to keep the barcode short. */
export function code128(input: string): Barcode {
	if (!input) throw new Error('Type something to encode.');
	for (const ch of input) {
		const c = ch.charCodeAt(0);
		if (c > 127) throw new Error(`Code 128 can only hold ASCII characters, not "${ch}".`);
	}
	const values: number[] = [];
	let set: 'A' | 'B' | 'C' | null = null;
	let i = 0;
	const digitRun = (from: number) => {
		let n = 0;
		while (from + n < input.length && /\d/.test(input[from + n])) n++;
		return n;
	};
	while (i < input.length) {
		const run = digitRun(i);
		// Use set C for 4+ digits (or 2+ at the very start/end of a digit-only string).
		const useC = run >= 4 || (run >= 2 && run === input.length - i && set === null && run % 2 === 0);
		if (useC) {
			if (set !== 'C') {
				values.push(set === null ? START_C : CODE_C);
				set = 'C';
			}
			let n = run - (run % 2);
			while (n > 0) {
				values.push(Number(input.slice(i, i + 2)));
				i += 2;
				n -= 2;
			}
			continue;
		}
		const c = input.charCodeAt(i);
		const needA = c < 32;
		const want: 'A' | 'B' = needA ? 'A' : set === 'A' && c < 96 ? 'A' : 'B';
		if (set !== want) {
			values.push(set === null ? (want === 'A' ? START_A : START_B) : want === 'A' ? CODE_A : CODE_B);
			set = want;
		}
		values.push(set === 'A' ? (c < 32 ? c + 64 : c - 32) : c - 32);
		i++;
	}
	let sum = values[0];
	for (let k = 1; k < values.length; k++) sum += values[k] * k;
	values.push(sum % 103, STOP);
	return { modules: bits(values.map((v) => C128[v]).join('')), text: input, guards: new Set(), quiet: 10 };
}

// ---------- Code 39 ----------

const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
const C39 = [
	'101001101101',
	'110100101011',
	'101100101011',
	'110110010101',
	'101001101011',
	'110100110101',
	'101100110101',
	'101001011011',
	'110100101101',
	'101100101101',
	'110101001011',
	'101101001011',
	'110110100101',
	'101011001011',
	'110101100101',
	'101101100101',
	'101010011011',
	'110101001101',
	'101101001101',
	'101011001101',
	'110101010011',
	'101101010011',
	'110110101001',
	'101011010011',
	'110101101001',
	'101101101001',
	'101010110011',
	'110101011001',
	'101101011001',
	'101011011001',
	'110010101011',
	'100110101011',
	'110011010101',
	'100101101011',
	'110010110101',
	'100110110101',
	'100101011011',
	'110010101101',
	'100110101101',
	'100100100101',
	'100100101001',
	'100101001001',
	'101001001001',
	'100101101101',
];

export function code39(input: string): Barcode {
	const t = input.toUpperCase();
	if (!t) throw new Error('Type something to encode.');
	for (const ch of t)
		if (ch === '*' || !C39_CHARS.includes(ch))
			throw new Error(`Code 39 holds A–Z, 0–9, space and - . $ / + % only, not "${ch}".`);
	const parts = [...`*${t}*`].map((ch) => C39[C39_CHARS.indexOf(ch)]);
	return { modules: bits(parts.join('0')), text: t, guards: new Set(), quiet: 10 };
}

export const SYMBOLOGIES: Record<
	Symbology,
	{ label: string; encode: (s: string) => Barcode; sample: string; hint: string }
> = {
	ean13: {
		label: 'EAN-13 (retail, worldwide)',
		encode: ean13,
		sample: '590123412345',
		hint: '12 digits; the 13th (check digit) is added.',
	},
	upca: {
		label: 'UPC-A (retail, US & Canada)',
		encode: upcA,
		sample: '03600029145',
		hint: '11 digits; the 12th (check digit) is added.',
	},
	ean8: {
		label: 'EAN-8 (small packs)',
		encode: ean8,
		sample: '9638507',
		hint: '7 digits; the 8th (check digit) is added.',
	},
	code128: {
		label: 'Code 128 (labels, shipping)',
		encode: code128,
		sample: 'TOOLI-2026-0042',
		hint: 'Any ASCII text: letters, digits and symbols.',
	},
	code39: {
		label: 'Code 39 (inventory, badges)',
		encode: code39,
		sample: 'ITEM 42',
		hint: 'A–Z, 0–9, space and - . $ / + %.',
	},
};

export interface RenderOptions {
	/** Pixels per module. */
	scale: number;
	/** Bar height in modules. */
	height: number;
	showText: boolean;
}

/** An SVG for the barcode. EAN/UPC put digits under the bars in the standard layout. */
export function barcodeSvg(code: Barcode, symbology: Symbology, o: RenderOptions): string {
	const font = 9; // in modules
	const textH = o.showText ? font + 2 : 0;
	const width = code.modules.length + code.quiet * 2;
	const height = o.height + textH + 4;
	let path = '';
	const ean = symbology === 'ean13' || symbology === 'upca' || symbology === 'ean8';
	for (let i = 0; i < code.modules.length;) {
		if (!code.modules[i]) {
			i++;
			continue;
		}
		let j = i;
		while (j < code.modules.length && code.modules[j] && code.guards.has(j) === code.guards.has(i)) j++;
		const h = o.height + (ean && o.showText && code.guards.has(i) ? font / 2 + 1 : 0);
		path += `M${code.quiet + i} 2h${j - i}v${h}h${-(j - i)}z`;
		i = j;
	}
	const texts: string[] = [];
	if (o.showText) {
		const y = 2 + o.height + font;
		const t = (x: number, s: string, anchor = 'middle') =>
			`<text x="${x}" y="${y}" text-anchor="${anchor}">${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
		const q = code.quiet;
		if (symbology === 'ean13') {
			texts.push(
				t(q - 2, code.text[0], 'end'),
				t(q + 3 + 21, code.text.slice(1, 7)),
				t(q + 50 + 21, code.text.slice(7)),
			);
		} else if (symbology === 'upca') {
			texts.push(
				t(q - 2, code.text[0], 'end'),
				t(q + 10 + 17.5, code.text.slice(1, 6)),
				t(q + 50 + 17.5, code.text.slice(6, 11)),
				t(q + 95 + 2, code.text[11], 'start'),
			);
		} else if (symbology === 'ean8') {
			texts.push(t(q + 3 + 14, code.text.slice(0, 4)), t(q + 36 + 14, code.text.slice(4)));
		} else texts.push(t(width / 2, symbology === 'code39' ? `*${code.text}*` : code.text));
	}
	const W = width * o.scale;
	const H = height * o.scale;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">` +
		`<rect width="${width}" height="${height}" fill="#fff"/>` +
		`<path d="${path}" fill="#000"/>` +
		(texts.length
			? `<g font-family="ui-monospace, Menlo, Consolas, monospace" font-size="${font}" fill="#000" shape-rendering="auto">${texts.join('')}</g>`
			: '') +
		'</svg>'
	);
}
