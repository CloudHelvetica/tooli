/** Decoding with Web Audio, and encoding to AAC (M4A) with Mediabunny. Browser only. */
import {
	AudioBufferSource,
	BufferTarget,
	canEncodeAudio,
	Mp4OutputFormat,
	Output,
	Quality,
} from 'mediabunny';

export async function decode(file: File): Promise<AudioBuffer> {
	const bytes = await file.arrayBuffer();
	// Decoding resamples to the context's rate; 48 kHz keeps full quality for any source.
	const context = new OfflineAudioContext(1, 1, 48000);
	try {
		return await context.decodeAudioData(bytes);
	} catch {
		throw new Error(
			"This browser can't decode the sound in this file. Try MP3, WAV, M4A, Ogg or an MP4 video.",
		);
	}
}

export async function canEncodeAac(): Promise<boolean> {
	try {
		return await canEncodeAudio('aac', {
			numberOfChannels: 2,
			sampleRate: 48000,
			quality: new Quality({ bitrate: 128_000 }),
		});
	} catch {
		return false;
	}
}

export async function encodeM4a(channels: Float32Array[], sampleRate: number): Promise<Blob> {
	const buffer = new AudioBuffer({
		length: Math.max(1, channels[0]!.length),
		numberOfChannels: channels.length,
		sampleRate,
	});
	channels.forEach((data, i) => buffer.copyToChannel(data as Float32Array<ArrayBuffer>, i));
	const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
	const source = new AudioBufferSource({
		codec: 'aac',
		quality: new Quality({ bitrate: channels.length === 1 ? 96_000 : 160_000 }),
	});
	output.addAudioTrack(source);
	await output.start();
	// Feed it in chunks of about 10 seconds to keep memory flat.
	const chunk = sampleRate * 10;
	for (let at = 0; at < buffer.length; at += chunk) {
		const len = Math.min(chunk, buffer.length - at);
		const part = new AudioBuffer({ length: len, numberOfChannels: channels.length, sampleRate });
		channels.forEach((data, i) =>
			part.copyToChannel(data.subarray(at, at + len) as Float32Array<ArrayBuffer>, i),
		);
		await source.add(part);
	}
	await output.finalize();
	return new Blob([output.target.buffer!], { type: 'audio/mp4' });
}
