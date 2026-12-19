import { describe, expect, it } from 'vitest';
import { DiskError, driveFor } from './disk';

describe('driveFor', () => {
	it('puts CDs, floppies and hard disks in the right drive', () => {
		expect(driveFor('TinyCore-current.iso', 25e6)).toBe('cdrom');
		expect(driveFor('freedos.img', 1_474_560)).toBe('fda');
		expect(driveFor('debian.img', 2e9)).toBe('hda');
		expect(driveFor('disk.raw', 1000)).toBe('hda');
	});

	it('explains formats v86 cannot read', () => {
		expect(() => driveFor('win.vmdk', 1e9)).toThrow(DiskError);
		expect(() => driveFor('arch.img.xz', 1e9)).toThrow(/compressed/);
	});
});
