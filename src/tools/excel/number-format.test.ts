import { describe, expect, it } from 'vitest';
import {
	dateKind,
	formatGeneral,
	formatNumber,
	formatText,
	isDateFormat,
	partsToSerial,
	serialToIso,
	serialToParts,
	splitSections,
} from './number-format';

describe('number formats', () => {
	it('splits sections, ignoring semicolons in quotes, brackets and escapes', () => {
		expect(splitSections('0;"a;b";\\;;@')).toEqual(['0', '"a;b"', '\\;', '@']);
	});

	it('renders decimals, thousands, percentages and scaling', () => {
		expect(formatNumber(1234.567, '#,##0.00')).toBe('1,234.57');
		expect(formatNumber(1234567.891, '#,##0')).toBe('1,234,568');
		expect(formatNumber(0.1234, '0.0%')).toBe('12.3%');
		expect(formatNumber(0.5, '0%')).toBe('50%');
		expect(formatNumber(12345678, '#,##0,')).toBe('12,346');
		expect(formatNumber(12345678, '0.0,,')).toBe('12.3');
		expect(formatNumber(1234, '00000')).toBe('01234');
		expect(formatNumber(5551234567, '(###) ###-####')).toBe('(555) 123-4567');
		expect(formatNumber(0.5, '#.##')).toBe('.5');
		expect(formatNumber(5, '#.##')).toBe('5.');
		expect(formatNumber(3.1, '0.0#')).toBe('3.1');
		expect(formatNumber(3.14159, '0.0#')).toBe('3.14');
		expect(formatNumber(2.5, '0.0??')).toBe('2.5  ');
	});

	it('rounds half away from zero on the decimal value, as Excel does', () => {
		expect(formatNumber(1.005, '0.00')).toBe('1.01');
		expect(formatNumber(2.5, '0')).toBe('3');
		expect(formatNumber(-2.5, '0')).toBe('-3');
		expect(formatNumber(9.995, '0.00')).toBe('10.00');
		expect(formatNumber(999.9, '#,##0')).toBe('1,000');
		expect(formatNumber(-0.0001, '0.00')).toBe('0.00');
	});

	it('uses the negative and zero sections, literals and currency', () => {
		expect(formatNumber(-1234.5, '#,##0.00;(#,##0.00)')).toBe('(1,234.50)');
		expect(formatNumber(-5, '"$"#,##0.00')).toBe('-$5.00');
		expect(formatNumber(0, '#,##0;-#,##0;"zero"')).toBe('zero');
		expect(formatNumber(7, '0" kg"')).toBe('7 kg');
		expect(formatNumber(7, '\\£0.00')).toBe('£7.00');
		expect(formatNumber(1234.5, '[$€-407] #,##0.00')).toBe('€ 1,234.50');
		expect(formatNumber(1234.5, '#,##0.00 [$€-1]')).toBe('1,234.50 €');
		expect(formatNumber(-3, '[Red]0;[Blue]-0')).toBe('-3');
		expect(formatNumber(1234.5, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)').trim()).toBe(
			'$1,234.50',
		);
		expect(formatNumber(-1234.5, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)').trim()).toBe(
			'$(1,234.50)',
		);
		expect(formatNumber(0, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)').trim()).toBe('$-');
	});

	it('supports conditions', () => {
		const code = '[>=1000000]0.0,,"M";[>=1000]0.0,"k";0';
		expect(formatNumber(2500000, code)).toBe('2.5M');
		expect(formatNumber(2500, code)).toBe('2.5k');
		expect(formatNumber(25, code)).toBe('25');
	});

	it('renders scientific notation and fractions', () => {
		expect(formatNumber(123456, '0.00E+00')).toBe('1.23E+05');
		expect(formatNumber(0.000123, '0.00E+00')).toBe('1.23E-04');
		expect(formatNumber(99999, '0.0E+0')).toBe('1.0E+5');
		expect(formatNumber(12345, '##0.0E+0')).toBe('12.3E+3');
		expect(formatNumber(1.5, '# ?/?')).toBe('1 1/2');
		expect(formatNumber(0.25, '# ?/?')).toBe('1/4');
		expect(formatNumber(3, '# ?/?')).toBe('3');
		// The numerator is padded to its placeholders' width, so fractions line up.
		expect(formatNumber(3.14159, '# ??/??')).toBe('3  1/7');
		expect(formatNumber(0.75, '?/8')).toBe('6/8');
	});

	it('formats General with up to 15 significant digits', () => {
		expect(formatGeneral(0.30000000000000004)).toBe('0.3');
		expect(formatGeneral(1234.5)).toBe('1234.5');
		expect(formatGeneral(123456789012)).toBe('123456789012');
		expect(formatGeneral(1e20)).toBe('1E+20');
		expect(formatGeneral(-1.5e-7)).toBe('-1.5E-07');
		expect(formatNumber(-42, 'General')).toBe('-42');
		expect(formatNumber(42, '@')).toBe('42');
	});

	it('formats text with a text section', () => {
		expect(formatText('abc', '0;-0;0;"[" @ "]"')).toBe('[ abc ]');
		expect(formatText('abc', '@" units"')).toBe('abc units');
		expect(formatText('abc', '0.00')).toBe('abc');
	});
});

describe('dates', () => {
	it('recognises date and time formats, including custom ones', () => {
		for (const code of [
			'yyyy-mm-dd',
			'd/m/yy',
			'[h]:mm',
			'mm:ss',
			'h:mm AM/PM',
			'[$-409]mmmm d, yyyy',
			'dd"."mm"."yyyy',
		])
			expect(isDateFormat(code), code).toBe(true);
		for (const code of ['General', '0.00', '#,##0 "days"', '"Date: "0', '[Red]0.00', '\\d0', '@', '0.00E+00'])
			expect(isDateFormat(code), code).toBe(false);
		expect(dateKind('h:mm')).toBe('time');
		expect(dateKind('yyyy-mm-dd')).toBe('date');
		expect(dateKind('m/d/yy h:mm')).toBe('datetime');
		expect(dateKind('[h]:mm:ss')).toBe('duration');
		expect(dateKind('mmm-yy')).toBe('date');
		expect(dateKind('mm:ss')).toBe('time');
	});

	it('converts serial numbers in the 1900 system, with its fictitious leap day', () => {
		const iso = (serial: number) => serialToIso(serial, 'date');
		expect(iso(1)).toBe('1900-01-01');
		expect(iso(59)).toBe('1900-02-28');
		expect(iso(60)).toBe('1900-02-29');
		expect(iso(61)).toBe('1900-03-01');
		expect(iso(45366)).toBe('2024-03-15');
		expect(iso(2958465)).toBe('9999-12-31');
		expect(serialToIso(-1, 'date')).toBeUndefined();
		expect(serialToParts(0)).toMatchObject({ year: 1900, month: 1, day: 0 });
		expect(partsToSerial(2024, 3, 15)).toBe(45366);
		expect(partsToSerial(1900, 1, 1)).toBe(1);
		expect(partsToSerial(1900, 2, 28)).toBe(59);
		expect(partsToSerial(1900, 3, 1)).toBe(61);
		expect(partsToSerial(1899, 12, 31)).toBeUndefined();
		expect(partsToSerial(2023, 2, 29)).toBeUndefined();
		expect(partsToSerial(2024, 3, 15, 14, 30)).toBeCloseTo(45366.604166667, 9);
	});

	it('converts serial numbers in the 1904 system', () => {
		expect(serialToIso(0, 'date', true)).toBe('1904-01-01');
		expect(serialToIso(43904, 'date', true)).toBe('2024-03-15');
		expect(partsToSerial(2024, 3, 15, 0, 0, 0, 0, true)).toBe(43904);
		expect(formatNumber(43904, 'dddd d mmmm yyyy', true)).toBe('Friday 15 March 2024');
	});

	it('writes ISO text for dates, times, date-times and durations', () => {
		expect(serialToIso(45366.6041666667, 'datetime')).toBe('2024-03-15T14:30:00');
		expect(serialToIso(45366.6041666667, 'datetime', false, ' ')).toBe('2024-03-15 14:30:00');
		expect(serialToIso(45366.5, 'date')).toBe('2024-03-15T12:00:00');
		expect(serialToIso(0.25, 'time')).toBe('06:00:00');
		expect(serialToIso(0.5 + 0.25 / 86400, 'time')).toBe('12:00:00.250');
		expect(serialToIso(1.5, 'duration')).toBe('36:00:00');
		expect(serialToIso(-0.5, 'duration')).toBe('-12:00:00');
	});

	it('renders date and time formats', () => {
		expect(formatNumber(45366.6041666667, 'yyyy-mm-dd hh:mm')).toBe('2024-03-15 14:30');
		expect(formatNumber(45366, 'dddd, mmmm d, yyyy')).toBe('Friday, March 15, 2024');
		expect(formatNumber(45366, 'ddd d mmm yy')).toBe('Fri 15 Mar 24');
		expect(formatNumber(45366, 'mmmmm')).toBe('M');
		expect(formatNumber(45366.75, 'h:mm AM/PM')).toBe('6:00 PM');
		expect(formatNumber(45366.25, 'h:mm a/p')).toBe('6:00 a');
		expect(formatNumber(45366.5, 'd-mmm-yy')).toBe('15-Mar-24');
		expect(formatNumber(1.5, '[h]:mm')).toBe('36:00');
		expect(formatNumber(0.0625, '[mm]:ss')).toBe('90:00');
		expect(formatNumber(0.5, 'h:mm:ss')).toBe('12:00:00');
		expect(formatNumber(0.5 + 1.5 / 86400, 'hh:mm:ss.00')).toBe('12:00:01.50');
		expect(formatNumber(0.99999999, 'hh:mm:ss')).toBe('00:00:00');
		expect(formatNumber(1, 'dddd')).toBe('Sunday'); // Excel's own calendar
		expect(formatNumber(45366, 'yyyy年m月d日')).toBe('2024年3月15日');
		expect(formatNumber(14, 'yyyy-mm-dd')).toBe('1900-01-14');
		expect(formatNumber(-1, 'yyyy-mm-dd')).toBe('-1');
	});
});
