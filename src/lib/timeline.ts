/**
 * Drives a `<Timeline>` (src/components/ui/Timeline.astro): handles dragged with a pointer or moved
 * with the keyboard, exact times typed in, a playhead that follows an <audio> or <video> element,
 * and "Play selection". The time maths lives in ~/lib/media-time. Browser only.
 */
import {
	clampRange,
	formatLength,
	formatTime,
	keyStep,
	MIN_RANGE,
	moveHandle,
	parseTime,
	percentAt,
	timeAtPosition,
	type TimeRange,
} from './media-time';

type Handle = 'start' | 'end';

export interface TimelineOptions {
	/**
	 * Called whenever the selection changes. `final` is false while a handle is being dragged or a
	 * key held down, so expensive work can wait for the final value.
	 */
	onChange?: (range: TimeRange, final: boolean) => void;
	minLength?: number;
}

export class Timeline {
	readonly root: HTMLElement;
	#track: HTMLElement;
	#handles: Record<Handle, HTMLElement>;
	#fields: Record<Handle, HTMLInputElement>;
	#parts: Record<'before' | 'after' | 'selection' | 'playhead' | 'marker' | 'length' | 'error', HTMLElement>;
	#thumbs: HTMLElement;
	#wave: HTMLCanvasElement;
	#play: HTMLButtonElement;
	#playLabel: HTMLElement;
	#options: TimelineOptions;
	#duration = 0;
	#frameRate: number | null = null;
	#range: TimeRange = { start: 0, end: 0 };
	#media: HTMLMediaElement | null = null;
	#playingSelection = false;
	#frame = 0;
	#keyTimer: ReturnType<typeof setTimeout> | undefined;
	#detach: (() => void) | null = null;

	constructor(id: string, options: TimelineOptions = {}) {
		const root = document.getElementById(id);
		if (!root) throw new Error(`Timeline #${id} not found`);
		this.root = root;
		this.#options = options;
		const part = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!;
		this.#track = part('track');
		this.#thumbs = part('thumbs');
		this.#wave = part<HTMLCanvasElement>('wave');
		this.#play = part<HTMLButtonElement>('play');
		this.#playLabel = part('play-label');
		this.#handles = {
			start: root.querySelector<HTMLElement>('[data-handle="start"]')!,
			end: root.querySelector<HTMLElement>('[data-handle="end"]')!,
		};
		this.#fields = {
			start: document.getElementById(`${id}-start`) as HTMLInputElement,
			end: document.getElementById(`${id}-end`) as HTMLInputElement,
		};
		this.#parts = {
			before: part('before'),
			after: part('after'),
			selection: part('selection'),
			playhead: part('playhead'),
			marker: part('marker'),
			length: part('length'),
			error: part('error'),
		};
		for (const handle of ['start', 'end'] as const) this.#wireHandle(handle);
		this.#wireTrack();
		for (const handle of ['start', 'end'] as const) {
			this.#fields[handle].addEventListener('change', () => this.#typed(handle));
			this.#fields[handle].addEventListener('keydown', (event) => {
				if (event.key === 'Enter') this.#typed(handle);
			});
		}
		for (const button of root.querySelectorAll<HTMLButtonElement>('[data-set]')) {
			button.addEventListener('click', () => {
				if (!this.#media) return;
				const handle = button.dataset.set as Handle;
				this.#apply(
					moveHandle(this.#range, handle, this.#media.currentTime, this.#duration, this.#min),
					true,
				);
			});
		}
		this.#play.addEventListener('click', () => this.#togglePlay());
	}

	get #min(): number {
		return this.#options.minLength ?? MIN_RANGE;
	}

	get range(): TimeRange {
		return { ...this.#range };
	}

	get duration(): number {
		return this.#duration;
	}

	/** Show the timeline for media of `duration` seconds, optionally following a media element. */
	load(
		duration: number,
		range: TimeRange,
		media: HTMLMediaElement | null,
		frameRate: number | null = null,
	): void {
		this.#detach?.();
		this.#duration = duration;
		this.#frameRate = frameRate;
		this.#media = media;
		this.#playingSelection = false;
		this.clearThumbnails();
		this.setMarker(null);
		this.#error('');
		this.root.hidden = false;
		this.#play.hidden = !media;
		for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-set]')) button.hidden = !media;
		if (media) this.#follow(media);
		this.#apply(clampRange(range, duration, this.#min), true);
		this.#drawPlayhead();
	}

	/** Lock the selection while work that depends on it runs. */
	set disabled(value: boolean) {
		this.root.inert = value;
		this.root.classList.toggle('opacity-60', value);
	}

	/** Hide the timeline and stop following the media element. */
	reset(): void {
		this.#detach?.();
		this.#media = null;
		this.root.hidden = true;
		this.clearThumbnails();
	}

	/** Change the selection from code. */
	set(range: TimeRange): void {
		this.#apply(clampRange(range, this.#duration, this.#min), true);
	}

	/** Show a small marker under the track (e.g. where a copy without re-encoding will start). */
	setMarker(time: number | null, title = ''): void {
		const marker = this.#parts.marker;
		marker.hidden = time === null;
		if (time !== null) marker.style.left = `${percentAt(time, this.#duration)}%`;
		marker.title = title;
	}

	/** Empty canvases filling the track, one per thumbnail, for the page to draw frames into. */
	thumbnailCanvases(count: number): HTMLCanvasElement[] {
		this.clearThumbnails();
		return Array.from({ length: count }, () => {
			const canvas = document.createElement('canvas');
			canvas.className = 'h-full min-w-0 flex-1 object-cover';
			this.#thumbs.append(canvas);
			return canvas;
		});
	}

	/** How many thumbnails of this aspect ratio fit along the track. */
	thumbnailCount(aspect: number): number {
		const { width, height } = this.#track.getBoundingClientRect();
		return Math.max(2, Math.min(16, Math.ceil(width / Math.max(1, height * aspect))));
	}

	clearThumbnails(): void {
		this.#thumbs.replaceChildren();
		this.#wave.hidden = true;
	}

	/** Draw an audio waveform from peaks (one per column) across the track, scaled to the loudest. */
	drawWaveform(peaks: Float32Array): void {
		const canvas = this.#wave;
		const { width, height } = this.#track.getBoundingClientRect();
		const scale = Math.min(devicePixelRatio || 1, 2);
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		canvas.hidden = false;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = getComputedStyle(this.root).getPropertyValue('--accent') || '#5b5bd6';
		const mid = canvas.height / 2;
		const columns = canvas.width;
		const loudest = Math.max(0.01, ...peaks);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		for (let x = 0; x < columns; x++) {
			const peak = (peaks[Math.floor((x / columns) * peaks.length)] ?? 0) / loudest;
			const h = Math.max(1, peak * (canvas.height - 8));
			ctx.fillRect(x, mid - h / 2, 1, h);
		}
	}

	// ----- Internals -----

	#apply(range: TimeRange, final: boolean): void {
		this.#range = range;
		const { start, end } = range;
		const startPct = percentAt(start, this.#duration);
		const endPct = percentAt(end, this.#duration);
		this.#handles.start.style.left = `${startPct}%`;
		this.#handles.end.style.left = `${endPct}%`;
		this.#parts.before.style.width = `${startPct}%`;
		this.#parts.after.style.width = `${100 - endPct}%`;
		this.#parts.selection.style.left = `${startPct}%`;
		this.#parts.selection.style.width = `${endPct - startPct}%`;
		for (const handle of ['start', 'end'] as const) {
			const el = this.#handles[handle];
			const time = range[handle];
			el.setAttribute('aria-valuemin', '0');
			el.setAttribute('aria-valuemax', String(this.#duration));
			el.setAttribute('aria-valuenow', String(time));
			el.setAttribute('aria-valuetext', formatTime(time));
			if (document.activeElement !== this.#fields[handle]) this.#fields[handle].value = formatTime(time);
			this.#fields[handle].removeAttribute('aria-invalid');
		}
		this.#parts.length.textContent = formatLength(end - start);
		if (final) this.#error('');
		this.#options.onChange?.(this.range, final);
	}

	#error(message: string): void {
		this.#parts.error.textContent = message;
		this.#parts.error.hidden = !message;
	}

	#typed(handle: Handle): void {
		const field = this.#fields[handle];
		let time: number;
		try {
			time = parseTime(field.value);
		} catch (err) {
			field.setAttribute('aria-invalid', 'true');
			this.#error((err as Error).message);
			return;
		}
		const other = handle === 'start' ? this.#range.end : this.#range.start;
		if (handle === 'start' && time > other - this.#min) {
			field.setAttribute('aria-invalid', 'true');
			this.#error(`The start must be before the end (${formatTime(other)}).`);
			return;
		}
		if (handle === 'end' && time < other + this.#min) {
			field.setAttribute('aria-invalid', 'true');
			this.#error(`The end must be after the start (${formatTime(other)}).`);
			return;
		}
		field.value = formatTime(Math.min(time, this.#duration));
		this.#apply(moveHandle(this.#range, handle, time, this.#duration, this.#min), true);
		this.#seek(this.#range[handle]);
	}

	#wireHandle(handle: Handle): void {
		const el = this.#handles[handle];
		el.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			event.stopPropagation();
			el.focus();
			el.setPointerCapture(event.pointerId);
			const move = (e: PointerEvent) => {
				const rect = this.#track.getBoundingClientRect();
				const time = timeAtPosition(e.clientX, rect.left, rect.width, this.#duration);
				this.#apply(moveHandle(this.#range, handle, time, this.#duration, this.#min), false);
				this.#seek(this.#range[handle]);
			};
			const up = () => {
				el.removeEventListener('pointermove', move);
				el.removeEventListener('pointerup', up);
				el.removeEventListener('pointercancel', up);
				this.#apply(this.#range, true);
			};
			el.addEventListener('pointermove', move);
			el.addEventListener('pointerup', up);
			el.addEventListener('pointercancel', up);
		});
		el.addEventListener('keydown', (event) => {
			const step = keyStep(event.key, event.shiftKey, this.#duration, this.#frameRate);
			if (step === null) return;
			event.preventDefault();
			const time = Number.isFinite(step) ? this.#range[handle] + step : step;
			this.#apply(moveHandle(this.#range, handle, time, this.#duration, this.#min), false);
			this.#seek(this.#range[handle]);
			clearTimeout(this.#keyTimer);
			this.#keyTimer = setTimeout(() => this.#apply(this.#range, true), 400);
		});
	}

	#wireTrack(): void {
		this.#track.addEventListener('pointerdown', (event) => {
			if (!this.#media || event.button !== 0) return;
			const rect = this.#track.getBoundingClientRect();
			this.#seek(timeAtPosition(event.clientX, rect.left, rect.width, this.#duration));
		});
	}

	#seek(time: number): void {
		const media = this.#media;
		if (!media || !Number.isFinite(time)) return;
		this.#stopSelection();
		media.currentTime = time;
		this.#drawPlayhead(time);
	}

	#follow(media: HTMLMediaElement): void {
		const update = () => this.#drawPlayhead();
		const tick = () => {
			this.#drawPlayhead();
			if (this.#playingSelection && media.currentTime >= this.#range.end) {
				media.pause();
				media.currentTime = this.#range.end;
				this.#stopSelection();
			}
			if (!media.paused) this.#frame = requestAnimationFrame(tick);
		};
		const playing = () => {
			cancelAnimationFrame(this.#frame);
			this.#frame = requestAnimationFrame(tick);
		};
		const paused = () => {
			this.#stopSelection();
			this.#drawPlayhead();
		};
		media.addEventListener('timeupdate', update);
		media.addEventListener('seeked', update);
		media.addEventListener('play', playing);
		media.addEventListener('pause', paused);
		this.#detach = () => {
			cancelAnimationFrame(this.#frame);
			media.removeEventListener('timeupdate', update);
			media.removeEventListener('seeked', update);
			media.removeEventListener('play', playing);
			media.removeEventListener('pause', paused);
			this.#detach = null;
		};
	}

	#drawPlayhead(time = this.#media?.currentTime ?? 0): void {
		this.#parts.playhead.style.left = `${percentAt(time, this.#duration)}%`;
		this.#parts.playhead.hidden = !this.#media;
	}

	#togglePlay(): void {
		const media = this.#media;
		if (!media) return;
		if (this.#playingSelection) {
			media.pause();
			return;
		}
		media.currentTime = this.#range.start;
		this.#playingSelection = true;
		this.#playLabel.textContent = 'Stop';
		media.play().catch(() => this.#stopSelection());
	}

	#stopSelection(): void {
		if (!this.#playingSelection) return;
		this.#playingSelection = false;
		this.#playLabel.textContent = 'Play selection';
	}
}
