import { describe, expect, it } from 'vitest';
import {
	WORDS,
	decodeFrame,
	deviceName,
	encodeChunk,
	encodeControl,
	makeCode,
	packInvite,
	parseCode,
	rateText,
	routeText,
	safeFileName,
	safetyWords,
	sdpFingerprints,
	streamingHash,
	unpackInvite,
	type Control,
} from './logic';

const SDP = [
	'v=0',
	'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
	's=-',
	't=0 0',
	'a=group:BUNDLE 0',
	'a=extmap-allow-mixed',
	'a=msid-semantic: WMS',
	'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
	'c=IN IP4 0.0.0.0',
	'a=candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
	'a=candidate:2 1 udp 1686052607 203.0.113.9 54321 typ srflx raddr 192.168.1.20 rport 54321 generation 0',
	'a=ice-ufrag:abcd',
	'a=ice-pwd:0123456789abcdefghijklmn',
	'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
	'a=setup:actpass',
	'a=mid:0',
	'a=sctp-port:5000',
	'a=max-message-size:262144',
	'',
].join('\r\n');

describe('codes', () => {
	it('has 256 distinct lowercase words, so each random byte picks one evenly', () => {
		expect(WORDS).toHaveLength(256);
		expect(new Set(WORDS).size).toBe(256);
		for (const w of WORDS) expect(w).toMatch(/^[a-z]{3,8}$/);
	});

	it('makes a number and three words, and parses its own codes back', () => {
		for (let i = 0; i < 50; i++) {
			const code = makeCode();
			expect(code).toMatch(/^\d{1,3}(-[a-z]+){3}$/);
			expect(parseCode(code)).toBe(code);
		}
		const fixed = makeCode((b) => b.fill(0));
		expect(fixed).toBe(`2-${WORDS[0]}-${WORDS[0]}-${WORDS[0]}`);
	});

	it('accepts codes typed loosely or pasted as a link', () => {
		expect(parseCode('  482 Amber falcon RIVER ')).toBe('482-amber-falcon-river');
		expect(parseCode('0482--amber_falcon.river')).toBe('482-amber-falcon-river');
		expect(parseCode('https://tooli.tools/file-send#join=482-amber-falcon-river')).toBe(
			'482-amber-falcon-river',
		);
	});

	it('explains what is wrong with a bad code', () => {
		expect(() => parseCode('')).toThrow(/Enter the code/);
		expect(() => parseCode('amber-falcon-river')).toThrow(/starts with a number/);
		expect(() => parseCode('482-amber-falcon')).toThrow(/3 words/);
		expect(() => parseCode('482-amber-falcn-river')).toThrow(/“falcn”/);
	});
});

describe('invites', () => {
	it('round-trips an SDP, dropping lines a data channel does not need', async () => {
		const text = await packInvite({ type: 'offer', sdp: SDP });
		expect(text.startsWith('TS1.')).toBe(true);
		expect(text).toMatch(/^TS1\.[A-Za-z0-9_-]+$/);
		expect(text.length).toBeLessThan(SDP.length);
		const back = await unpackInvite(`Here you go: https://tooli.tools/file-send#invite=${text} thanks`);
		expect(back.type).toBe('offer');
		expect(back.sdp).toContain('a=fingerprint:sha-256 AA:BB');
		expect(back.sdp).toContain('typ srflx');
		expect(back.sdp).not.toContain('extmap-allow-mixed');
		expect(back.sdp.endsWith('\r\n')).toBe(true);
		expect((await unpackInvite(await packInvite({ type: 'answer', sdp: SDP }))).type).toBe('answer');
	});

	it('rejects text that is not an invite, or is cut short', async () => {
		await expect(unpackInvite('hello')).rejects.toThrow(/starts with “TS1.”/);
		const text = await packInvite({ type: 'offer', sdp: SDP });
		await expect(unpackInvite(text.slice(0, 40))).rejects.toThrow(/incomplete or damaged/);
	});
});

describe('safety words', () => {
	it('finds fingerprints and gives both ends the same three words', () => {
		const a = sdpFingerprints(SDP);
		expect(a).toHaveLength(1);
		const b = ['11:22:33'];
		const one = safetyWords(a, b);
		expect(one).toHaveLength(3);
		expect(safetyWords(b, a)).toEqual(one);
		expect(safetyWords(a, ['44:55:66'])).not.toEqual(one);
		expect(safetyWords(a, [])).toEqual([]);
	});
});

describe('frames', () => {
	it('round-trips control messages and chunks', () => {
		const offer: Control = { t: 'offer', id: 'x1', files: [{ name: 'a.txt', size: 3, type: 'text/plain' }] };
		expect(decodeFrame(encodeControl(offer))).toEqual({ kind: 'control', message: offer });
		const chunk = decodeFrame(encodeChunk(new Uint8Array([7, 8, 9])));
		expect(chunk?.kind).toBe('chunk');
		expect(chunk?.kind === 'chunk' && [...chunk.data]).toEqual([7, 8, 9]);
		const end: Control = { t: 'end', id: 'x1', index: 0, sha256: 'a'.repeat(64) };
		expect(decodeFrame(encodeControl(end))).toEqual({ kind: 'control', message: end });
	});

	it('cleans names and drops malformed messages from the other device', () => {
		const evil = encodeControl({
			t: 'offer',
			id: 'x',
			files: [{ name: '../../etc/passwd', size: 1, type: 'text/html"><script>' }],
		});
		const parsed = decodeFrame(evil);
		expect(parsed).toEqual({
			kind: 'control',
			message: { t: 'offer', id: 'x', files: [{ name: 'passwd', size: 1, type: '' }] },
		});
		const raw = (o: unknown) => {
			const json = new TextEncoder().encode(JSON.stringify(o));
			return Uint8Array.of(0, ...json);
		};
		expect(decodeFrame(new Uint8Array())).toBeNull();
		expect(decodeFrame(Uint8Array.of(9, 1))).toBeNull();
		expect(decodeFrame(Uint8Array.of(0, 123))).toBeNull();
		expect(decodeFrame(raw({ t: 'offer', id: 'x', files: [] }))).toBeNull();
		expect(decodeFrame(raw({ t: 'offer', id: 'x', files: [{ name: 'a', size: -1 }] }))).toBeNull();
		expect(decodeFrame(raw({ t: 'file', id: 'x', index: 1.5 }))).toBeNull();
		expect(decodeFrame(raw({ t: 'end', id: 'x', index: 0, sha256: 'nope' }))).toBeNull();
		expect(decodeFrame(raw({ t: 'reply', id: 'has space', ok: true }))).toBeNull();
		expect(decodeFrame(raw({ t: 'nope' }))).toBeNull();
	});

	it('makes received file names safe to save', () => {
		expect(safeFileName('C:\\Users\\me\\photo.jpg')).toBe('photo.jpg');
		expect(safeFileName('..')).toBe('file');
		expect(safeFileName('.bashrc')).toBe('bashrc');
		expect(safeFileName('a<b>:c?.txt')).toBe('a_b__c_.txt');
		expect(safeFileName('CON.txt')).toBe('_CON.txt');
		expect(safeFileName('bad\u0000name\u001f.pdf ')).toBe('badname.pdf');
		const long = safeFileName(`${'x'.repeat(300)}.jpeg`);
		expect(long).toHaveLength(200);
		expect(long.endsWith('.jpeg')).toBe(true);
	});

	it('hashes a stream the same as all at once', () => {
		const h = streamingHash();
		h.update(new TextEncoder().encode('ab'));
		h.update(new TextEncoder().encode('c'));
		expect(h.hex()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	});
});

describe('display', () => {
	it('names devices', () => {
		expect(
			deviceName(
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
			),
		).toBe('Chrome on macOS');
		expect(
			deviceName(
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1',
			),
		).toBe('Safari on iPhone');
		expect(
			deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'),
		).toBe('Firefox on Windows');
		expect(deviceName('')).toBe('Browser');
	});

	it('shows speed and time left', () => {
		expect(rateText(0, 100, 1)).toBe('');
		expect(rateText(5_000_000, 10_000_000, 1)).toBe('5.0 MB/s · 1 s left');
		expect(rateText(1_000_000, 601_000_000, 1)).toBe('1.0 MB/s · 10 min left');
		expect(rateText(500, 500, 1)).toBe('500 B/s · almost done');
	});

	it('describes the route', () => {
		expect(routeText('host', 'host')).toBe('directly, on the same network');
		expect(routeText('srflx', 'host')).toBe('directly, over the internet');
		expect(routeText('relay', 'srflx')).toBe('through a relay server');
		expect(routeText()).toBe('');
	});
});
