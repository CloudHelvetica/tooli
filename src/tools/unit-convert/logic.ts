/** Unit conversion (linear units plus temperature) and percentage calculations. */

export interface Unit {
	id: string;
	label: string;
	/** Multiply by this to get the base unit. Temperature uses toBase/fromBase instead. */
	factor?: number;
	toBase?: (v: number) => number;
	fromBase?: (v: number) => number;
}

export interface Quantity {
	id: string;
	label: string;
	units: Unit[];
}

const u = (id: string, label: string, factor: number): Unit => ({ id, label, factor });

export const QUANTITIES: Quantity[] = [
	{
		id: 'length',
		label: 'Length',
		units: [
			u('mm', 'Millimetres (mm)', 0.001),
			u('cm', 'Centimetres (cm)', 0.01),
			u('m', 'Metres (m)', 1),
			u('km', 'Kilometres (km)', 1000),
			u('in', 'Inches (in)', 0.0254),
			u('ft', 'Feet (ft)', 0.3048),
			u('yd', 'Yards (yd)', 0.9144),
			u('mi', 'Miles (mi)', 1609.344),
			u('nmi', 'Nautical miles', 1852),
		],
	},
	{
		id: 'mass',
		label: 'Weight',
		units: [
			u('mg', 'Milligrams (mg)', 1e-6),
			u('g', 'Grams (g)', 0.001),
			u('kg', 'Kilograms (kg)', 1),
			u('t', 'Tonnes (t)', 1000),
			u('oz', 'Ounces (oz)', 0.028349523125),
			u('lb', 'Pounds (lb)', 0.45359237),
			u('st', 'Stone (st)', 6.35029318),
			u('ton', 'US tons', 907.18474),
		],
	},
	{
		id: 'temperature',
		label: 'Temperature',
		units: [
			{ id: 'c', label: 'Celsius (°C)', toBase: (v) => v, fromBase: (v) => v },
			{
				id: 'f',
				label: 'Fahrenheit (°F)',
				toBase: (v) => ((v - 32) * 5) / 9,
				fromBase: (v) => (v * 9) / 5 + 32,
			},
			{ id: 'k', label: 'Kelvin (K)', toBase: (v) => v - 273.15, fromBase: (v) => v + 273.15 },
		],
	},
	{
		id: 'volume',
		label: 'Volume',
		units: [
			u('ml', 'Millilitres (ml)', 0.001),
			u('l', 'Litres (l)', 1),
			u('m3', 'Cubic metres (m³)', 1000),
			u('tsp', 'Teaspoons (US)', 0.00492892159375),
			u('tbsp', 'Tablespoons (US)', 0.01478676478125),
			u('floz', 'Fluid ounces (US)', 0.0295735295625),
			u('cup', 'Cups (US)', 0.2365882365),
			u('pt', 'Pints (US)', 0.473176473),
			u('ukpt', 'Pints (UK)', 0.56826125),
			u('gal', 'Gallons (US)', 3.785411784),
			u('ukgal', 'Gallons (UK)', 4.54609),
		],
	},
	{
		id: 'area',
		label: 'Area',
		units: [
			u('cm2', 'Square centimetres', 1e-4),
			u('m2', 'Square metres', 1),
			u('ha', 'Hectares', 1e4),
			u('km2', 'Square kilometres', 1e6),
			u('in2', 'Square inches', 0.00064516),
			u('ft2', 'Square feet', 0.09290304),
			u('ac', 'Acres', 4046.8564224),
			u('mi2', 'Square miles', 2589988.110336),
		],
	},
	{
		id: 'speed',
		label: 'Speed',
		units: [
			u('mps', 'Metres per second', 1),
			u('kph', 'Kilometres per hour', 1 / 3.6),
			u('mph', 'Miles per hour', 0.44704),
			u('kn', 'Knots', 1852 / 3600),
			u('fps', 'Feet per second', 0.3048),
		],
	},
	{
		id: 'data',
		label: 'Data',
		units: [
			u('b', 'Bits', 1 / 8),
			u('B', 'Bytes', 1),
			u('kB', 'Kilobytes (kB, 1000)', 1e3),
			u('MB', 'Megabytes (MB, 1000²)', 1e6),
			u('GB', 'Gigabytes (GB, 1000³)', 1e9),
			u('TB', 'Terabytes (TB, 1000⁴)', 1e12),
			u('KiB', 'Kibibytes (KiB, 1024)', 1024),
			u('MiB', 'Mebibytes (MiB, 1024²)', 1024 ** 2),
			u('GiB', 'Gibibytes (GiB, 1024³)', 1024 ** 3),
			u('TiB', 'Tebibytes (TiB, 1024⁴)', 1024 ** 4),
		],
	},
	{
		id: 'time',
		label: 'Time',
		units: [
			u('ms', 'Milliseconds', 0.001),
			u('s', 'Seconds', 1),
			u('min', 'Minutes', 60),
			u('h', 'Hours', 3600),
			u('d', 'Days', 86400),
			u('wk', 'Weeks', 604800),
			u('yr', 'Years (365.25 days)', 31557600),
		],
	},
	{
		id: 'energy',
		label: 'Energy',
		units: [
			u('j', 'Joules (J)', 1),
			u('kj', 'Kilojoules (kJ)', 1000),
			u('cal', 'Calories (cal)', 4.184),
			u('kcal', 'Kilocalories (kcal)', 4184),
			u('wh', 'Watt-hours (Wh)', 3600),
			u('kwh', 'Kilowatt-hours (kWh)', 3.6e6),
			u('btu', 'BTU', 1055.05585262),
		],
	},
	{
		id: 'pressure',
		label: 'Pressure',
		units: [
			u('pa', 'Pascals (Pa)', 1),
			u('kpa', 'Kilopascals (kPa)', 1000),
			u('bar', 'Bar', 1e5),
			u('psi', 'PSI', 6894.757293168),
			u('atm', 'Atmospheres', 101325),
			u('mmhg', 'mmHg', 133.322387415),
		],
	},
	{
		id: 'fuel',
		label: 'Fuel economy',
		units: [
			{ id: 'kpl', label: 'Kilometres per litre', toBase: (v) => v, fromBase: (v) => v },
			{ id: 'l100', label: 'Litres per 100 km', toBase: (v) => 100 / v, fromBase: (v) => 100 / v },
			{
				id: 'mpg',
				label: 'Miles per gallon (US)',
				toBase: (v) => (v * 1.609344) / 3.785411784,
				fromBase: (v) => (v * 3.785411784) / 1.609344,
			},
			{
				id: 'ukmpg',
				label: 'Miles per gallon (UK)',
				toBase: (v) => (v * 1.609344) / 4.54609,
				fromBase: (v) => (v * 4.54609) / 1.609344,
			},
		],
	},
];

export function quantity(id: string): Quantity {
	const q = QUANTITIES.find((q) => q.id === id);
	if (!q) throw new Error(`Unknown quantity ${id}`);
	return q;
}

/** Parse a number typed with commas, spaces or a leading +. */
export function parseNumber(text: string): number {
	const t = text
		.trim()
		.replace(/[\s,_]/g, '')
		.replace(/^\+/, '');
	if (!t) throw new Error('Enter a number.');
	const n = Number(t);
	if (!Number.isFinite(n)) throw new Error(`"${text.trim()}" isn't a number.`);
	return n;
}

export function convert(value: number, quantityId: string, from: string, to: string): number {
	const q = quantity(quantityId);
	const a = q.units.find((x) => x.id === from);
	const b = q.units.find((x) => x.id === to);
	if (!a || !b) throw new Error('Unknown unit.');
	const base = a.toBase ? a.toBase(value) : value * a.factor!;
	return b.fromBase ? b.fromBase(base) : base / b.factor!;
}

/** Up to 10 significant digits, without trailing zeros or exponent noise for ordinary sizes. */
export function formatNumber(n: number): string {
	if (!Number.isFinite(n)) return '—';
	if (n === 0) return '0';
	const abs = Math.abs(n);
	if (abs >= 1e15 || abs < 1e-9) return n.toPrecision(8).replace(/\.?0+e/, 'e');
	const p = Number(n.toPrecision(10));
	return p.toLocaleString('en-US', { maximumFractionDigits: 10, useGrouping: true });
}

/** Percentage calculations: each takes two numbers and gives a result with a sentence. */
export type PercentMode = 'of' | 'is-what' | 'change' | 'increase' | 'decrease';

export function percent(mode: PercentMode, a: number, b: number): { value: number; sentence: string } {
	const f = formatNumber;
	switch (mode) {
		case 'of': {
			const v = (a / 100) * b;
			return { value: v, sentence: `${f(a)}% of ${f(b)} is ${f(v)}` };
		}
		case 'is-what': {
			if (b === 0) throw new Error("Can't take a percentage of zero.");
			const v = (a / b) * 100;
			return { value: v, sentence: `${f(a)} is ${f(v)}% of ${f(b)}` };
		}
		case 'change': {
			if (a === 0) throw new Error("Can't work out a percentage change from zero.");
			const v = ((b - a) / Math.abs(a)) * 100;
			return {
				value: v,
				sentence: `From ${f(a)} to ${f(b)} is ${v >= 0 ? 'an increase' : 'a decrease'} of ${f(Math.abs(v))}%`,
			};
		}
		case 'increase': {
			const v = a * (1 + b / 100);
			return { value: v, sentence: `${f(a)} increased by ${f(b)}% is ${f(v)}` };
		}
		case 'decrease': {
			const v = a * (1 - b / 100);
			return { value: v, sentence: `${f(a)} less ${f(b)}% is ${f(v)} (you save ${f(a - v)})` };
		}
	}
}
