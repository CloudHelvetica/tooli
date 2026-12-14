/**
 * Capturing for the recorder: the screen, camera and microphone, mixing sound with Web Audio,
 * and drawing the screen with a round webcam bubble onto a canvas. Browser only.
 */
import { bubbleRect, fitWithin, squareCrop, type BubbleSize, type Corner } from './logic';

/** Ask to share a screen, window or tab, with its sound where the browser offers it. */
export async function captureDisplay(withAudio: boolean): Promise<MediaStream> {
	return navigator.mediaDevices.getDisplayMedia({
		video: { frameRate: { ideal: 30 } },
		audio: withAudio,
		// Chrome: offer "share system audio" and let the person switch tabs while sharing.
		systemAudio: withAudio ? 'include' : 'exclude',
		surfaceSwitching: 'include',
	} as DisplayMediaStreamOptions);
}

export async function captureCamera(deviceId: string): Promise<MediaStream> {
	return navigator.mediaDevices.getUserMedia({
		video: {
			...(deviceId ? { deviceId: { exact: deviceId } } : {}),
			width: { ideal: 1280 },
			height: { ideal: 720 },
			frameRate: { ideal: 30 },
		},
	});
}

export async function captureMicrophone(deviceId: string): Promise<MediaStream> {
	return navigator.mediaDevices.getUserMedia({
		audio: {
			...(deviceId ? { deviceId: { exact: deviceId } } : {}),
			echoCancellation: true,
			noiseSuppression: true,
			autoGainControl: true,
		},
	});
}

export function stopStream(stream: MediaStream | null | undefined): void {
	for (const track of stream?.getTracks() ?? []) track.stop();
}

/**
 * Mixes sound sources into one track for the recorder, and measures the microphone for the
 * level meter. Create it during a click, so the browser lets it play.
 */
export class AudioMixer {
	readonly context = new AudioContext();
	readonly #destination = this.context.createMediaStreamDestination();
	readonly #sources: MediaStreamAudioSourceNode[] = [];
	#analyser: AnalyserNode | null = null;
	#samples = new Float32Array(2048);

	/** Add a stream's sound to the mix; `meter` makes it the one the level meter shows. */
	add(stream: MediaStream, meter = false): void {
		if (!stream.getAudioTracks().length) return;
		const source = this.context.createMediaStreamSource(stream);
		source.connect(this.#destination);
		this.#sources.push(source);
		if (meter) {
			this.#analyser = this.context.createAnalyser();
			this.#analyser.fftSize = 2048;
			source.connect(this.#analyser);
		}
	}

	get hasSound(): boolean {
		return this.#sources.length > 0;
	}

	get track(): MediaStreamTrack | null {
		return this.hasSound ? (this.#destination.stream.getAudioTracks()[0] ?? null) : null;
	}

	/** The latest block of microphone samples, or null without a microphone. */
	samples(): Float32Array | null {
		if (!this.#analyser) return null;
		this.#analyser.getFloatTimeDomainData(this.#samples);
		return this.#samples;
	}

	close(): void {
		for (const source of this.#sources) source.disconnect();
		void this.context.close().catch(() => {});
	}
}

async function playing(stream: MediaStream): Promise<HTMLVideoElement> {
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.srcObject = stream;
	await video.play();
	return video;
}

/**
 * A ticker that keeps going in a background tab. Timers and animation frames almost stop
 * when the person switches to the window they are recording; a worker's timer doesn't.
 */
function backgroundTicker(fps: number, tick: () => void): () => void {
	const source = `setInterval(() => postMessage(0), ${Math.round(1000 / fps)});`;
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	const worker = new Worker(url);
	URL.revokeObjectURL(url);
	worker.onmessage = tick;
	return () => worker.terminate();
}

export interface BubbleLayout {
	corner: Corner;
	size: BubbleSize;
}

/** Draws the shared screen with the webcam in a round bubble, as one video track. */
export class Compositor {
	readonly canvas = document.createElement('canvas');
	readonly stream: MediaStream;
	layout: BubbleLayout;
	#screen: HTMLVideoElement;
	#camera: HTMLVideoElement;
	#ctx: CanvasRenderingContext2D;
	#stop: () => void;

	private constructor(screen: HTMLVideoElement, camera: HTMLVideoElement, layout: BubbleLayout, fps: number) {
		this.#screen = screen;
		this.#camera = camera;
		this.layout = layout;
		const settings = (screen.srcObject as MediaStream).getVideoTracks()[0]?.getSettings();
		const size = fitWithin(
			settings?.width || screen.videoWidth || 1280,
			settings?.height || screen.videoHeight || 720,
			1920,
			1080,
		);
		this.canvas.width = size.width;
		this.canvas.height = size.height;
		const ctx = this.canvas.getContext('2d', { alpha: false });
		if (!ctx) throw new Error("This browser couldn't create a canvas to combine the screen and camera.");
		this.#ctx = ctx;
		this.#draw();
		this.stream = this.canvas.captureStream(fps);
		this.#stop = backgroundTicker(fps, () => this.#draw());
	}

	static async create(
		screen: MediaStream,
		camera: MediaStream,
		layout: BubbleLayout,
		fps = 30,
	): Promise<Compositor> {
		const [screenVideo, cameraVideo] = await Promise.all([playing(screen), playing(camera)]);
		return new Compositor(screenVideo, cameraVideo, layout, fps);
	}

	#draw(): void {
		const ctx = this.#ctx;
		const { width, height } = this.canvas;
		const screen = this.#screen;
		ctx.fillStyle = '#000';
		ctx.fillRect(0, 0, width, height);
		if (screen.videoWidth) {
			// The shared surface can change size (a resized window): letterbox it.
			const scale = Math.min(width / screen.videoWidth, height / screen.videoHeight);
			const w = screen.videoWidth * scale;
			const h = screen.videoHeight * scale;
			ctx.drawImage(screen, (width - w) / 2, (height - h) / 2, w, h);
		}
		const camera = this.#camera;
		if (!camera.videoWidth) return;
		const bubble = bubbleRect(width, height, this.layout.corner, this.layout.size);
		const crop = squareCrop(camera.videoWidth, camera.videoHeight);
		const r = bubble.width / 2;
		const cx = bubble.x + r;
		const cy = bubble.y + r;
		ctx.save();
		ctx.beginPath();
		ctx.arc(cx, cy, r, 0, Math.PI * 2);
		ctx.clip();
		ctx.drawImage(
			camera,
			crop.x,
			crop.y,
			crop.width,
			crop.height,
			bubble.x,
			bubble.y,
			bubble.width,
			bubble.height,
		);
		ctx.restore();
		ctx.beginPath();
		ctx.arc(cx, cy, r - 1.5, 0, Math.PI * 2);
		ctx.lineWidth = Math.max(2, Math.round(r / 40));
		ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
		ctx.stroke();
	}

	stop(): void {
		this.#stop();
		stopStream(this.stream);
		for (const video of [this.#screen, this.#camera]) video.srcObject = null;
	}
}
