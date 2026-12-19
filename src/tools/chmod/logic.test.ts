import { describe, expect, it } from 'vitest';
import {
	applyChmod,
	describeMode,
	parseAny,
	parseOctal,
	parseSymbolic,
	toChmodSymbolic,
	toOctal,
	toSymbolic,
} from './logic';

describe('chmod', () => {
	it('round-trips octal and symbolic', () => {
		expect(toSymbolic(parseOctal('755'))).toBe('rwxr-xr-x');
		expect(toSymbolic(parseOctal('644'))).toBe('rw-r--r--');
		expect(toOctal(parseSymbolic('rwxr-x---'))).toBe('750');
		expect(toOctal(parseSymbolic('-rw-------'))).toBe('600');
		expect(toOctal(parseSymbolic('drwxrwxrwt'))).toBe('1777');
	});
	it('shows special bits', () => {
		expect(toSymbolic(0o4755)).toBe('rwsr-xr-x');
		expect(toSymbolic(0o2644)).toBe('rw-r-Sr--');
		expect(toSymbolic(0o1777)).toBe('rwxrwxrwt');
		expect(toOctal(0o4755)).toBe('4755');
		expect(toOctal(parseSymbolic('rwsr-xr-x'))).toBe('4755');
	});
	it('applies chmod expressions', () => {
		expect(toOctal(applyChmod(0o644, 'u+x'))).toBe('744');
		expect(toOctal(applyChmod(0o777, 'go-w'))).toBe('755');
		expect(toOctal(applyChmod(0o777, 'a=r,u+w'))).toBe('644');
		expect(toOctal(applyChmod(0o644, '+x'))).toBe('755');
		expect(toOctal(applyChmod(0o644, 'a+X'))).toBe('644');
		expect(toOctal(applyChmod(0o744, 'a+X'))).toBe('755');
		expect(toOctal(applyChmod(0o755, 'u+s'))).toBe('4755');
		expect(toOctal(applyChmod(0o777, '+t'))).toBe('1777');
	});
	it('detects the notation', () => {
		expect(toOctal(parseAny('0755', 0))).toBe('755');
		expect(toOctal(parseAny('rw-r--r--', 0))).toBe('644');
		expect(toOctal(parseAny('o-r', 0o644))).toBe('640');
		expect(() => parseAny('999', 0)).toThrow();
		expect(() => parseAny('hello', 0)).toThrow(/chmod syntax/);
		expect(() => parseAny('', 0)).toThrow();
	});
	it('describes', () => {
		expect(toChmodSymbolic(0o750)).toBe('u=rwx,g=rx,o=');
		const d = describeMode(0o757);
		expect(d[0]).toBe('The owner can read, change and run.');
		expect(d[1]).toBe('The group can read and run.');
		expect(d.at(-1)).toMatch(/anyone/);
	});
});
