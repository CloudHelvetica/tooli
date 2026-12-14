import { describe, expect, it, vi } from 'vitest';
import { Channel, header, safeName } from './channel';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** Everything the channel has queued for the guest, pulled in chunks of `max`. */
function drain(channel: Channel, max = 4096): string {
	let out = '';
	while (channel.busy) out += text(channel.pull(max)!);
	return out;
}

describe('header', () => {
	it('formats one line and refuses line breaks in paths', () => {
		expect(text(header('FILE', 5, '644', '/root/a b.txt'))).toBe('FILE 5 644 /root/a b.txt\n');
		expect(() => header('FILE', 0, '644', 'bad\nname')).toThrow(/line breaks/);
	});
});

describe('safeName', () => {
	it('keeps only a plain file name', () => {
		expect(safeName('../../etc/passwd')).toBe('passwd');
		expect(safeName('C:\\Users\\me\\report.pdf')).toBe('report.pdf');
		expect(safeName('bad\u0007name\n.txt')).toBe('badname.txt');
		expect(safeName('..')).toBe('file');
		expect(safeName('', 'download')).toBe('download');
	});
});

describe('Channel', () => {
	it('sends a header and the data, in chunks no bigger than asked, and reports progress', () => {
		const channel = new Channel();
		const progress = vi.fn();
		void channel.request('FILE', '644', '/root/x', [bytes('abcdef'), bytes('gh')], progress);
		const chunks: string[] = [];
		while (channel.busy) chunks.push(text(channel.pull(4)!));
		expect(chunks.join('')).toBe('FILE 8 644 /root/x\nabcdefgh');
		expect(chunks.every((chunk) => chunk.length <= 4)).toBe(true);
		expect(channel.pull(4)).toBeUndefined();
		expect(progress).toHaveBeenLastCalledWith(27, 27);
	});

	it('is not busy once the last byte is taken', () => {
		const channel = new Channel();
		channel.resize(80, 24);
		expect(channel.busy).toBe(true);
		expect(text(channel.pull(1000)!)).toBe('SIZE 0 - 80x24\n');
		expect(channel.busy).toBe(false);
	});

	it('resolves requests on OK and rejects with the reason on ERR, in any order', async () => {
		const channel = new Channel();
		const a = channel.request('FILE', '644', '/root/a', [bytes('1')]);
		const b = channel.request('UNTAR', '-', '/var/lib/tooli/images/x/rootfs', [bytes('2')]);
		drain(channel);
		channel.receive(bytes('ERR /var/lib/tooli/images/x/rootfs: tar: short read\nOK /root/a\n'));
		await expect(a).resolves.toBeUndefined();
		await expect(b).rejects.toThrow('tar: short read');
	});

	it('handles replies split across reads, and READY', async () => {
		const channel = new Channel();
		const done = channel.request('FILE', '644', '/root/a', [bytes('1')]);
		channel.receive(bytes('REA'));
		channel.receive(bytes('DY\nOK /ro'));
		channel.receive(bytes('ot/a\n'));
		await expect(channel.ready).resolves.toBeUndefined();
		await expect(done).resolves.toBeUndefined();
	});

	it('collects downloads, including ones split across reads and empty files', () => {
		const download = vi.fn();
		const channel = new Channel({ download });
		channel.receive(bytes('SEND 5 - ../notes.txt\nhel'));
		channel.receive(bytes('loSEND 0 - empty\nOK nothing\n'));
		expect(download.mock.calls.map(([name, data]) => [name, text(data)])).toEqual([
			['notes.txt', 'hello'],
			['empty', ''],
		]);
	});

	it('fails pending requests when closed', async () => {
		const channel = new Channel();
		const pending = channel.request('FILE', '644', '/root/a', [bytes('1')]);
		channel.close('Turned off.');
		await expect(pending).rejects.toThrow('Turned off.');
		expect(channel.busy).toBe(false);
	});
});
