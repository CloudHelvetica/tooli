/**
 * Encrypts or decrypts one file at a time off the page's main thread: scrypt alone takes about a
 * second, and large files stream through for much longer. The file is read in chunks and the
 * result gathered into a Blob, so neither is held in memory as a whole. Browser only.
 */
import {
	collectBlob,
	counter,
	decryptStream,
	encryptStream,
	toAgeError,
	type DecryptOptions,
	type EncryptOptions,
	type ErrorKind,
} from './logic';

export type Job =
	| { mode: 'encrypt'; file: File; options: EncryptOptions }
	| { mode: 'decrypt'; file: File; options: DecryptOptions };

export type Reply =
	| { type: 'progress'; done: number }
	| { type: 'done'; blob: Blob }
	| { type: 'error'; kind?: ErrorKind; message: string };

const scope = self as unknown as {
	onmessage: ((event: MessageEvent<Job>) => void) | null;
	postMessage(reply: Reply): void;
};

scope.onmessage = async ({ data: job }) => {
	let last = 0;
	const progress = counter((done) => {
		const now = performance.now();
		if (now - last < 100) return;
		last = now;
		scope.postMessage({ type: 'progress', done });
	});
	try {
		const input = job.file.stream().pipeThrough(progress);
		const output =
			job.mode === 'encrypt'
				? await encryptStream(input, job.options)
				: await decryptStream(input, job.options);
		const type = job.mode === 'encrypt' && job.options.armor ? 'text/plain' : 'application/octet-stream';
		scope.postMessage({ type: 'done', blob: await collectBlob(output, type) });
	} catch (err) {
		if (job.mode === 'decrypt') {
			const error = toAgeError(err);
			scope.postMessage({ type: 'error', kind: error.kind, message: error.message });
		} else {
			scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
		}
	}
};
