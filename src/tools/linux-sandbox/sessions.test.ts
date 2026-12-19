import { describe, expect, it } from 'vitest';
import { SessionError, decodeSession, encodeSession, imageId } from './sessions';

describe('saved sessions', () => {
	it('round-trips the state and what the page needs', async () => {
		const state = new Uint8Array(100_000).map((_, i) => i % 251).buffer;
		const file = await encodeSession({
			image: 'abc123',
			memoryMB: 512,
			savedAt: 1_700_000_000_000,
			screen: 'sandbox:~# ls\r\n',
			state,
		});
		expect(file.size).toBeLessThan(20_000);
		const session = await decodeSession(file);
		expect(session).toMatchObject({ image: 'abc123', memoryMB: 512, screen: 'sandbox:~# ls\r\n' });
		expect(new Uint8Array(session.state)).toEqual(new Uint8Array(state));
	});

	it('refuses other files', async () => {
		await expect(decodeSession(new Blob(['hello']))).rejects.toThrow(SessionError);
		const gzipped = await new Response(
			new Blob(['not a session']).stream().pipeThrough(new CompressionStream('gzip')),
		).blob();
		await expect(decodeSession(gzipped)).rejects.toThrow(/not a saved/);
	});

	it('names the image build by its folder', () => {
		expect(imageId('vendor/linux/3f2a9b/')).toBe('3f2a9b');
	});
});
