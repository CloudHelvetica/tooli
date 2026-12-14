/**
 * The OCR engine: Tesseract compiled to WebAssembly, run by tesseract.js in a worker so the
 * page stays responsive. It loads on first use, entirely from our own origin
 * (/vendor/tesseract/, see astro.config.ts): the worker script, the engine (with SIMD where
 * the browser supports it) and the English model — about 6 MB, which the service worker
 * keeps for offline use. Browser only.
 */
import type Tesseract from 'tesseract.js';
import { url } from '~/lib/url';
import type { TesseractBlock } from './logic';

/** A tiny module that uses a SIMD instruction, so it only validates where WebAssembly SIMD works. */
const SIMD_PROBE = new Uint8Array([
	0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98,
	11,
]);

const vendor = (file: string) => new URL(url(`/vendor/tesseract/${file}`), location.href).href;

export const LOAD_FAILED =
	"The OCR engine couldn't be loaded. It downloads once (about 6 MB) and then works offline — check your connection and try again.";

export interface Recognition {
	text: string;
	/** Mean confidence, 0–100. */
	confidence: number;
	blocks: TesseractBlock[];
}

/** Loading the engine and model, or reading the page. */
export type Stage = 'loading' | 'reading';

/** Thrown by `recognise` when `cancel()` stopped it. */
export class Cancelled extends Error {
	constructor() {
		super('Cancelled.');
		this.name = 'Cancelled';
	}
}

export class OcrEngine {
	private worker: Promise<Tesseract.Worker> | undefined;
	private progress: ((stage: Stage, fraction: number) => void) | undefined;
	private stop: (() => void) | undefined;

	private load(): Promise<Tesseract.Worker> {
		if (this.worker) return this.worker;
		const worker = (async () => {
			const { createWorker, OEM, PSM } = (await import('tesseract.js')).default;
			const simd = WebAssembly.validate(SIMD_PROBE);
			const instance = await createWorker('eng', OEM.LSTM_ONLY, {
				workerPath: vendor('worker.min.js'),
				// Start the worker from its own URL rather than a blob, so the engine finds its
				// .wasm file beside it.
				workerBlobURL: false,
				corePath: vendor(simd ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'),
				langPath: vendor('').replace(/\/$/, ''),
				gzip: true,
				// The service worker already keeps the model; don't store a second copy in IndexedDB.
				cacheMethod: 'none',
				logger: (message) =>
					this.progress?.(message.status === 'recognizing text' ? 'reading' : 'loading', message.progress),
				// Failures reach the caller as rejected promises; without this tesseract.js also throws.
				errorHandler: () => {},
			});
			// Find columns and blocks on the page (Tesseract's API defaults to one block of text).
			await instance.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
			return instance;
		})();
		this.worker = worker;
		worker.catch(() => {
			if (this.worker === worker) this.worker = undefined;
		});
		return worker;
	}

	/**
	 * Read the text in a grey PGM image (see `toPgm`) scanned at `dpi`. Rejects with `Cancelled`
	 * if `cancel()` is called, and with a readable Error if the engine can't load or read it.
	 */
	async recognise(
		image: Uint8Array,
		dpi: number,
		onProgress: (stage: Stage, fraction: number) => void,
	): Promise<Recognition> {
		const cancelled = new Promise<never>((_, reject) => {
			this.stop = () => reject(new Cancelled());
		});
		this.progress = onProgress;
		try {
			let worker: Tesseract.Worker;
			try {
				worker = await Promise.race([this.load(), cancelled]);
			} catch (err) {
				if (err instanceof Cancelled) throw err;
				throw new Error(LOAD_FAILED);
			}
			// Within the range Tesseract accepts, which warns about anything else.
			const resolution = Math.min(Math.max(Math.round(dpi), 70), 2400);
			const options = { user_defined_dpi: String(resolution) } as Partial<Tesseract.RecognizeOptions>;
			const job = worker.recognize(image as unknown as Tesseract.ImageLike, options, {
				text: true,
				blocks: true,
			});
			try {
				const { data } = await Promise.race([job, cancelled]);
				return {
					text: data.text,
					confidence: data.confidence,
					blocks: (data.blocks ?? []) as TesseractBlock[],
				};
			} catch (err) {
				if (err instanceof Cancelled) throw err;
				throw new Error(`Tesseract couldn't read this image (${String(err).replace(/^Error: /, '')}).`);
			}
		} finally {
			this.stop = undefined;
			this.progress = undefined;
		}
	}

	/** Stop the current recognition and shut the worker down; the next call starts a new one. */
	cancel(): void {
		const worker = this.worker;
		this.worker = undefined;
		this.stop?.();
		void worker?.then(
			(instance) => instance.terminate(),
			() => {},
		);
	}
}
