/**
 * Screen & Webcam Recorder: what each mode captures, the file format, where the webcam bubble
 * goes, the timer, the microphone meter and readable errors. Pure: no DOM.
 */

export type ModeId = 'screen' | 'screen-camera' | 'camera' | 'microphone';

export interface Mode {
	label: string;
	hint: string;
	icon: string;
	/** Asks to share a screen, window or tab. */
	display: boolean;
	/** Uses the webcam. */
	camera: boolean;
	/** Records video (the microphone mode records sound only). */
	video: boolean;
}

export const MODES: Record<ModeId, Mode> = {
	screen: {
		label: 'Screen',
		hint: 'A screen, window or browser tab',
		icon: 'monitor',
		display: true,
		camera: false,
		video: true,
	},
	'screen-camera': {
		label: 'Screen and camera',
		hint: 'Your screen with your webcam in a corner',
		icon: 'picture-in-picture-2',
		display: true,
		camera: true,
		video: true,
	},
	camera: {
		label: 'Camera',
		hint: 'Just your webcam',
		icon: 'webcam',
		display: false,
		camera: true,
		video: true,
	},
	microphone: {
		label: 'Microphone',
		hint: 'Sound only',
		icon: 'mic',
		display: false,
		camera: false,
		video: false,
	},
};

export interface Support {
	/** navigator.mediaDevices.getDisplayMedia exists (not on most phones). */
	display: boolean;
	/** navigator.mediaDevices.getUserMedia exists. */
	userMedia: boolean;
	/** MediaRecorder exists. */
	recorder: boolean;
}

/** Why a mode can't be used in this browser, or null when it can. */
export function modeUnavailable(mode: ModeId, support: Support): string | null {
	if (!support.recorder)
		return "This browser can't record media. Try a recent Chrome, Edge, Firefox or Safari.";
	const m = MODES[mode];
	if (m.display && !support.display) {
		return "This browser can't record the screen (phones and tablets usually can't). You can still record the camera or microphone.";
	}
	if ((m.camera || !m.display) && !support.userMedia) {
		return "This browser can't use the camera or microphone here. Pages must be opened over HTTPS for that.";
	}
	return null;
}

// ----- Formats -----

export type FormatId = 'auto' | 'webm' | 'mp4';

export const FORMATS: Record<FormatId, string> = {
	auto: 'Best for this browser',
	webm: 'WebM',
	mp4: 'MP4',
};

interface Candidate {
	mimeType: string;
	container: 'webm' | 'mp4';
	/** Plain-English description of the codecs. */
	codecs: string;
}

const VIDEO_CANDIDATES: Candidate[] = [
	{ mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', container: 'mp4', codecs: 'H.264 video, AAC sound' },
	{ mimeType: 'video/webm;codecs=vp9,opus', container: 'webm', codecs: 'VP9 video, Opus sound' },
	{ mimeType: 'video/webm;codecs=vp8,opus', container: 'webm', codecs: 'VP8 video, Opus sound' },
	{ mimeType: 'video/webm', container: 'webm', codecs: 'the browser’s default codecs' },
	{ mimeType: 'video/mp4;codecs=avc1,opus', container: 'mp4', codecs: 'H.264 video, Opus sound' },
	{ mimeType: 'video/mp4', container: 'mp4', codecs: 'the browser’s default codecs' },
];

const AUDIO_CANDIDATES: Candidate[] = [
	{ mimeType: 'audio/mp4;codecs=mp4a.40.2', container: 'mp4', codecs: 'AAC' },
	{ mimeType: 'audio/webm;codecs=opus', container: 'webm', codecs: 'Opus' },
	{ mimeType: 'audio/webm', container: 'webm', codecs: 'the browser’s default codec' },
	{ mimeType: 'audio/mp4;codecs=opus', container: 'mp4', codecs: 'Opus' },
	{ mimeType: 'audio/mp4', container: 'mp4', codecs: 'the browser’s default codec' },
];

export interface RecordingFormat {
	/** For MediaRecorder; '' lets the browser choose. */
	mimeType: string;
	extension: 'webm' | 'mp4' | 'm4a';
	label: string;
	/** Set when the chosen format isn't available and another is used instead. */
	note: string | null;
}

/**
 * The MediaRecorder format to use. "Auto" takes MP4 only with AAC sound, which plays almost
 * everywhere (Safari, and Chrome and Edge where they can encode AAC); otherwise WebM.
 */
export function chooseFormat(
	format: FormatId,
	video: boolean,
	isSupported: (mimeType: string) => boolean,
): RecordingFormat | null {
	const candidates = video ? VIDEO_CANDIDATES : AUDIO_CANDIDATES;
	const supported = candidates.filter((c) => isSupported(c.mimeType));
	const make = (c: Candidate, note: string | null = null): RecordingFormat => {
		const extension = c.container === 'webm' ? 'webm' : video ? 'mp4' : 'm4a';
		const name = c.container === 'webm' ? 'WebM' : video ? 'MP4' : 'M4A';
		return { mimeType: c.mimeType, extension, label: `${name} (${c.codecs})`, note };
	};
	if (!supported.length) return null;
	if (format === 'auto') {
		const aac = supported.find((c) => c.container === 'mp4' && c.mimeType.includes('mp4a'));
		return make(aac ?? supported.find((c) => c.container === 'webm') ?? supported[0]!);
	}
	const wanted = supported.find((c) => c.container === format);
	if (wanted) return make(wanted);
	const other = supported[0]!;
	return make(
		other,
		`This browser can't record ${format === 'mp4' ? 'MP4' : 'WebM'}, so it records ${make(other).label}.`,
	);
}

// ----- Quality -----

export type QualityId = 'standard' | 'high';
export const QUALITIES: Record<QualityId, string> = {
	standard: 'Standard (smaller file)',
	high: 'High (sharper text and motion)',
};

/** Video bitrate for the recorder: about 0.08 (standard) or 0.16 (high) bits per pixel per frame. */
export function videoBitrate(quality: QualityId, width: number, height: number, fps: number): number {
	const bitsPerPixel = quality === 'high' ? 0.16 : 0.08;
	const bitrate = width * height * Math.min(60, Math.max(5, fps || 30)) * bitsPerPixel;
	return Math.round(Math.min(25_000_000, Math.max(500_000, bitrate)));
}

export const AUDIO_BITRATE = 128_000;

/** Megabytes per minute for a total bitrate, for showing before recording. */
export function bytesPerMinute(bitsPerSecond: number): number {
	return (bitsPerSecond / 8) * 60;
}

// ----- Webcam bubble -----

export type Corner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export const CORNERS: Record<Corner, string> = {
	'bottom-right': 'Bottom right',
	'bottom-left': 'Bottom left',
	'top-right': 'Top right',
	'top-left': 'Top left',
};

export type BubbleSize = 'small' | 'medium' | 'large';
export const BUBBLE_SIZES: Record<BubbleSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };
const BUBBLE_SCALE: Record<BubbleSize, number> = { small: 0.2, medium: 0.28, large: 0.38 };

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Where the round webcam bubble goes on a canvas: a square in the chosen corner, with a margin. */
export function bubbleRect(
	canvasWidth: number,
	canvasHeight: number,
	corner: Corner,
	size: BubbleSize,
): Rect {
	const short = Math.min(canvasWidth, canvasHeight);
	const d = Math.round(short * BUBBLE_SCALE[size]);
	const margin = Math.round(short * 0.035);
	const x = corner.endsWith('right') ? canvasWidth - margin - d : margin;
	const y = corner.startsWith('bottom') ? canvasHeight - margin - d : margin;
	return { x, y, width: d, height: d };
}

/** The centred square of a camera frame to draw into the bubble. */
export function squareCrop(width: number, height: number): Rect {
	const side = Math.min(width, height);
	return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), width: side, height: side };
}

/** Fit a size inside a box, keeping its shape, never enlarging, with even sides for encoders. */
export function fitWithin(
	width: number,
	height: number,
	maxWidth: number,
	maxHeight: number,
): { width: number; height: number } {
	const scale = Math.min(1, maxWidth / width, maxHeight / height);
	const even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
	return { width: even(width), height: even(height) };
}

// ----- Timer -----

/** A stopwatch that can pause. Times are passed in (milliseconds), so it is easy to test. */
export class Stopwatch {
	#elapsed = 0;
	#since: number | null = null;

	start(now: number): void {
		this.#elapsed = 0;
		this.#since = now;
	}

	pause(now: number): void {
		if (this.#since === null) return;
		this.#elapsed += now - this.#since;
		this.#since = null;
	}

	resume(now: number): void {
		if (this.#since === null) this.#since = now;
	}

	get running(): boolean {
		return this.#since !== null;
	}

	/** Milliseconds recorded so far, not counting pauses. */
	elapsed(now: number): number {
		return this.#elapsed + (this.#since === null ? 0 : now - this.#since);
	}
}

/** The recording clock: "0:07", "12:34", "1:02:03". */
export function formatClock(milliseconds: number): string {
	const total = Math.max(0, Math.floor(milliseconds / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = String(total % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export const COUNTDOWNS = [0, 3, 5, 10] as const;

// ----- Microphone level -----

/** The loudest sample and the RMS level of a block of samples, in dBFS (0 is full scale). */
export function level(samples: Float32Array): { peak: number; rms: number } {
	let peak = 0;
	let sum = 0;
	for (const v of samples) {
		const a = Math.abs(v);
		if (a > peak) peak = a;
		sum += v * v;
	}
	const toDb = (v: number) => (v > 0 ? Math.max(-100, 20 * Math.log10(v)) : -100);
	return { peak: toDb(peak), rms: toDb(samples.length ? Math.sqrt(sum / samples.length) : 0) };
}

/** Meter position from 0 to 1 for a level in dBFS, over a 60 dB range. */
export function meterFraction(db: number): number {
	return Math.min(1, Math.max(0, (db + 60) / 60));
}

/** A meter that rises at once and falls slowly, like a hardware one. */
export function smoothLevel(previous: number, next: number, elapsedMs: number, fallDbPerSecond = 30): number {
	return next >= previous ? next : Math.max(next, previous - (fallDbPerSecond * elapsedMs) / 1000);
}

// ----- Devices -----

export interface DeviceLike {
	deviceId: string;
	label: string;
	kind: string;
}

/** Choices for a device picker; browsers hide labels until permission is given. */
export function deviceChoices(
	devices: DeviceLike[],
	kind: 'videoinput' | 'audioinput',
): { value: string; label: string }[] {
	const noun = kind === 'videoinput' ? 'Camera' : 'Microphone';
	return devices
		.filter((d) => d.kind === kind && d.deviceId !== 'communications')
		.map((d, i) => ({ value: d.deviceId, label: d.label || `${noun} ${i + 1}` }));
}

// ----- Errors -----

/** A readable message for a getUserMedia / getDisplayMedia / MediaRecorder failure. */
export function describeError(
	name: string,
	what: 'screen' | 'camera' | 'microphone' | 'camera and microphone',
): string {
	switch (name) {
		case 'NotAllowedError':
		case 'PermissionDeniedError':
			return what === 'screen'
				? 'Screen sharing was cancelled or blocked. Choose what to share in the browser’s window to start.'
				: `The browser wasn't allowed to use the ${what}. Allow it in the site settings (the icon beside the address) and try again.`;
		case 'NotFoundError':
		case 'DevicesNotFoundError':
			return `No ${what} was found. Plug one in or choose another recording mode.`;
		case 'NotReadableError':
		case 'TrackStartError':
			return `The ${what} couldn't be started. Another app may be using it; close that app and try again.`;
		case 'OverconstrainedError':
			return `The chosen ${what} is no longer available. Pick another one.`;
		case 'AbortError':
			return `Starting the ${what} was interrupted. Try again.`;
		case 'SecurityError':
			return `This page isn't allowed to use the ${what}. It must be opened over HTTPS.`;
		default:
			return `The ${what} couldn't be started (${name || 'unknown error'}).`;
	}
}

/** "recording-2026-03-01-14-05-09.webm", in local time. */
export function fileName(date: Date, extension: string): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
	return `recording-${stamp}.${extension}`;
}

/** How to mix the sound sources into the recording. */
export function audioPlan(
	mode: ModeId,
	options: { microphone: boolean; systemAudio: boolean },
	sharedHasAudio: boolean,
): { microphone: boolean; system: boolean } {
	const m = MODES[mode];
	if (!m.display) return { microphone: mode === 'microphone' || options.microphone, system: false };
	return { microphone: options.microphone, system: options.systemAudio && sharedHasAudio };
}
