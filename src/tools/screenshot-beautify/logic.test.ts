import { describe, expect, it } from 'vitest';
import { gradientLine, layout } from './logic';

describe('screenshot-beautify', () => {
	it('pads around the screenshot', () => {
		const l = layout(1000, 500, { padding: 0.1, aspect: 0, frame: 'none' });
		expect(l).toMatchObject({ width: 1200, height: 700, x: 100, y: 100, w: 1000, h: 500, bar: 0 });
	});
	it('adds a frame bar and meets an aspect ratio', () => {
		const l = layout(1200, 600, { padding: 0.05, aspect: 1, frame: 'mac' });
		expect(l.bar).toBe(44);
		expect(l.width).toBe(l.height);
		expect(l.h).toBe(644);
		expect(l.x).toBe((l.width - 1200) / 2);
	});
	it('places gradient ends like CSS', () => {
		const [x0, y0, x1, y1] = gradientLine(100, 100, 180);
		expect([x0, y0, x1, y1].map((n) => Math.round(n))).toEqual([50, 0, 50, 100]);
		const d = gradientLine(100, 100, 90).map((n) => Math.round(n));
		expect(d).toEqual([0, 50, 100, 50]);
	});
});
