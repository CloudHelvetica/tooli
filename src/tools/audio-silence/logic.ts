/** Finding silence in audio and cutting it out. Pure: works on Float32Array channel data. */

/** Loudness per window, in dBFS (RMS over all channels, the loudest channel wins). */
export function levels(channels: Float32Array[], sampleRate: number, windowSeconds = 0.01): Float32Array {
	const size = Math.max(1, Math.round(sampleRate * windowSeconds));
	const length = channels[0]?.length ?? 0;
	const count = Math.ceil(length / size);
	const out = new Float32Array(count);
	for (let w = 0; w < count; w++) {
		let loudest = 0;
		const start = w * size;
		const end = Math.min(length, start + size);
		for (const data of channels) {
			let sum = 0;
			for (let i = start; i < end; i++) sum += data[i]! * data[i]!;
			loudest = Math.max(loudest, sum / Math.max(1, end - start));
		}
		out[w] = loudest > 0 ? 10 * Math.log10(loudest) : -120;
	}
	return out;
}

/** A threshold a little above the background noise: the quiet 10% of the audio plus 12 dB. */
export function autoThreshold(dbs: Float32Array): number {
	if (!dbs.length) return -45;
	const sorted = Float32Array.from(dbs).sort();
	const floor = sorted[Math.floor(sorted.length * 0.1)]!;
	return Math.round(Math.min(-25, Math.max(-65, floor + 12)));
}

export interface SilenceOptions {
	/** Below this many dBFS counts as silence. */
	thresholdDb: number;
	/** Silences shorter than this (seconds) are left alone. */
	minSilence: number;
	/** 'edges': only the start and end; 'all': every pause too. */
	mode: 'edges' | 'all';
	/** How much of each removed pause to keep (seconds), so speech doesn't run together. */
	keepPause: number;
}

export interface Range {
	start: number;
	end: number;
}

/** The parts of the audio to keep, in seconds. */
export function keepRanges(
	dbs: Float32Array,
	windowSeconds: number,
	duration: number,
	o: SilenceOptions,
): Range[] {
	// Silent runs of windows.
	const silences: Range[] = [];
	let runStart = -1;
	for (let w = 0; w <= dbs.length; w++) {
		const silent = w < dbs.length && dbs[w]! < o.thresholdDb;
		if (silent && runStart < 0) runStart = w;
		if (!silent && runStart >= 0) {
			silences.push({ start: runStart * windowSeconds, end: Math.min(duration, w * windowSeconds) });
			runStart = -1;
		}
	}
	const removed: Range[] = [];
	const pad = Math.max(0, o.keepPause) / 2;
	for (const s of silences) {
		const atStart = s.start <= 0;
		const atEnd = s.end >= duration - 1e-9;
		if (atStart && atEnd) return []; // all silence
		if (s.end - s.start < o.minSilence && !atStart && !atEnd) continue;
		if (atStart) removed.push({ start: 0, end: Math.max(0, s.end - Math.min(pad, 0.1)) });
		else if (atEnd) removed.push({ start: Math.min(duration, s.start + Math.min(pad, 0.1)), end: duration });
		else if (o.mode === 'all') {
			const start = s.start + pad;
			const end = s.end - pad;
			if (end - start > 0.01) removed.push({ start, end });
		}
	}
	const keep: Range[] = [];
	let at = 0;
	for (const r of removed) {
		if (r.start > at + 1e-6) keep.push({ start: at, end: r.start });
		at = Math.max(at, r.end);
	}
	if (at < duration - 1e-6) keep.push({ start: at, end: duration });
	return keep.filter((r) => r.end - r.start > 0.005);
}

export const totalLength = (ranges: Range[]) => ranges.reduce((s, r) => s + r.end - r.start, 0);

/** Copy the kept ranges of each channel into new arrays, with a 5 ms fade at each cut to avoid clicks. */
export function splice(channels: Float32Array[], sampleRate: number, ranges: Range[]): Float32Array[] {
	const fade = Math.round(sampleRate * 0.005);
	const spans = ranges.map(
		(r) => [Math.round(r.start * sampleRate), Math.round(r.end * sampleRate)] as const,
	);
	const length = spans.reduce((s, [a, b]) => s + (b - a), 0);
	return channels.map((data) => {
		const out = new Float32Array(length);
		let o = 0;
		spans.forEach(([a, b], index) => {
			const end = Math.min(b, data.length);
			out.set(data.subarray(a, end), o);
			const n = end - a;
			const f = Math.min(fade, Math.floor(n / 2));
			if (index > 0) for (let i = 0; i < f; i++) out[o + i]! *= i / f;
			if (index < spans.length - 1) for (let i = 0; i < f; i++) out[o + n - 1 - i]! *= i / f;
			o += n;
		});
		return out;
	});
}

/** 16-bit PCM WAV. */
export function encodeWav(channels: Float32Array[], sampleRate: number): Uint8Array {
	const n = channels.length;
	const frames = channels[0]?.length ?? 0;
	const dataSize = frames * n * 2;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);
	const ascii = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
	ascii(0, 'RIFF');
	view.setUint32(4, 36 + dataSize, true);
	ascii(8, 'WAVE');
	ascii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, n, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * n * 2, true);
	view.setUint16(32, n * 2, true);
	view.setUint16(34, 16, true);
	ascii(36, 'data');
	view.setUint32(40, dataSize, true);
	let at = 44;
	for (let f = 0; f < frames; f++)
		for (let c = 0; c < n; c++) {
			const s = Math.max(-1, Math.min(1, channels[c]![f]!));
			view.setInt16(at, s < 0 ? s * 0x8000 : s * 0x7fff, true);
			at += 2;
		}
	return new Uint8Array(buffer);
}
