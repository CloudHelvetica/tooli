/**
 * QR codes in and out, for tools that pass short text between devices (browser only):
 * `drawQr` paints text as a QR code into an `<svg>`, and `scanQr` watches a camera until it sees
 * a code. The QR & Barcode Scanner has its own, fuller camera UI.
 */
import { matrixToPath, qrMatrix } from '../tools/qr-code/logic';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Draw `text` as a black-on-white QR code filling `svg` (give it a white, padded container). */
export function drawQr(svg: SVGSVGElement, text: string, ecc: 'L' | 'M' | 'Q' | 'H' = 'L'): void {
	const matrix = qrMatrix(text, ecc, 2);
	svg.setAttribute('viewBox', `0 0 ${matrix.size} ${matrix.size}`);
	svg.setAttribute('shape-rendering', 'crispEdges');
	const background = document.createElementNS(SVG_NS, 'rect');
	background.setAttribute('width', String(matrix.size));
	background.setAttribute('height', String(matrix.size));
	background.setAttribute('fill', '#fff');
	const path = document.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', matrixToPath(matrix.modules));
	path.setAttribute('fill', '#000');
	svg.replaceChildren(background, path);
}

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };
type DetectorClass = {
	new (options?: { formats: string[] }): Detector;
	getSupportedFormats(): Promise<string[]>;
};

async function qrDetector(): Promise<
	(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => Promise<string | null>
> {
	const Native = (globalThis as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
	try {
		if (Native && (await Native.getSupportedFormats()).includes('qr_code')) {
			const detector = new Native({ formats: ['qr_code'] });
			return async (canvas) => (await detector.detect(canvas).catch(() => []))[0]?.rawValue ?? null;
		}
	} catch {
		/* fall back to jsQR */
	}
	const { default: jsQR } = await import('jsqr');
	return async (canvas, ctx) => {
		const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		return jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
	};
}

/** A readable message for a camera that could not start. */
export function cameraError(error: unknown): string {
	const name = error instanceof DOMException ? error.name : '';
	if (name === 'NotAllowedError')
		return 'Camera access was blocked. Allow it in your browser’s site settings.';
	if (name === 'NotFoundError' || name === 'OverconstrainedError')
		return 'No camera was found on this device.';
	if (name === 'NotReadableError') return 'The camera is in use by another app.';
	return error instanceof Error ? error.message : String(error);
}

/**
 * Show the camera in `video` and call `onCode` with each QR code's text until `accept` returns
 * true for one (or the returned `stop` is called). Rejects if the camera can't start.
 */
export async function scanQr(
	video: HTMLVideoElement,
	accept: (text: string) => boolean | Promise<boolean>,
): Promise<{ stop(): void; done: Promise<void> }> {
	if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser can’t use a camera here.');
	const detect = await qrDetector();
	const stream = await navigator.mediaDevices.getUserMedia({
		video: { facingMode: { ideal: 'environment' } },
		audio: false,
	});
	video.srcObject = stream;
	video.muted = true;
	video.playsInline = true;
	await video.play().catch(() => {});
	let running = true;
	const stop = () => {
		running = false;
		stream.getTracks().forEach((t) => t.stop());
		video.srcObject = null;
	};
	const done = (async () => {
		const canvas = document.createElement('canvas');
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		let last = '';
		while (running) {
			if (video.readyState >= 2 && video.videoWidth) {
				const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
				canvas.width = Math.round(video.videoWidth * scale);
				canvas.height = Math.round(video.videoHeight * scale);
				ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
				const text = await detect(canvas, ctx);
				if (text && text !== last) {
					last = text;
					if (await accept(text)) {
						navigator.vibrate?.(60);
						stop();
						break;
					}
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
	})();
	return { stop, done };
}
