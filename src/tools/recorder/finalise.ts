/**
 * Tidies a finished recording with Mediabunny (MPL-2.0): browsers write WebM recordings as a
 * live stream, with no length and no index, so players can't show the duration or seek. Copying
 * the tracks into a new file (nothing is re-encoded) adds both. Browser only.
 */
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Conversion,
	Input,
	Mp4OutputFormat,
	Output,
	WebMOutputFormat,
} from 'mediabunny';

export interface Finished {
	blob: Blob;
	/** Seconds, as read back from the file; null if it couldn't be read. */
	duration: number | null;
	/** True when the file was rewritten with its length and index. */
	tidied: boolean;
}

async function durationOf(blob: Blob): Promise<number | null> {
	const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
	try {
		const duration = await input.computeDuration();
		return duration > 0 ? duration : null;
	} catch {
		return null;
	} finally {
		input.dispose();
	}
}

export async function finalise(recorded: Blob, mimeType: string): Promise<Finished> {
	const mp4 = /mp4/.test(mimeType);
	const input = new Input({ source: new BlobSource(recorded), formats: ALL_FORMATS });
	try {
		const output = new Output({
			format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
			target: new BufferTarget(),
		});
		const conversion = await Conversion.init({ input, output, showWarnings: false });
		if (!conversion.isValid || conversion.discardedTracks.length) throw new Error('Not copyable');
		await conversion.execute();
		const buffer = (output.target as BufferTarget).buffer;
		if (!buffer) throw new Error('Empty');
		const blob = new Blob([buffer], { type: mimeType.split(';')[0] });
		return { blob, duration: await durationOf(blob), tidied: true };
	} catch {
		// Keep the recording as the browser wrote it: it plays, but may not show its length.
		return { blob: recorded, duration: await durationOf(recorded), tidied: false };
	} finally {
		input.dispose();
	}
}
