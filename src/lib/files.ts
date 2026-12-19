/**
 * Browser helpers for tools that take files. Pair with `<FileDrop id="…" />`.
 * Files are read with the File API and never uploaded anywhere.
 */
import { $, toast } from './dom';
import { consumeHandoffFlag, takeHandoff } from './handoff';

/**
 * Call `handler` with the files the user picks, drops anywhere on the page,
 * or pastes (e.g. a screenshot). The drop zone with this id highlights while
 * a file is dragged over the window. Files opened with Tooli from the OS, shared
 * to it or handed over by the /open chooser arrive the same way.
 */
export function onFiles(id: string, handler: (files: File[]) => void): void {
	if (consumeHandoffFlag()) {
		takeHandoff()
			.then((files) => files.length && handler(files))
			.catch(() => toast("Couldn't open the files you sent to Tooli. Choose them again."));
	}

	const zone = $(id);
	const input = $<HTMLInputElement>(`${id}-input`);

	input.addEventListener('change', () => {
		const files = [...(input.files ?? [])];
		// Reset so picking the same file again still fires `change`.
		input.value = '';
		if (files.length) handler(files);
	});

	const sampleButton = zone.querySelector<HTMLButtonElement>('[data-samples]');
	sampleButton?.addEventListener('click', async () => {
		try {
			handler(await loadSamples(JSON.parse(sampleButton.dataset.samples!) as string[]));
		} catch {
			toast("Couldn't load the sample file.");
		}
	});

	const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
	let depth = 0;
	const reset = () => {
		depth = 0;
		delete zone.dataset.dragging;
	};
	window.addEventListener('dragenter', (event) => {
		if (!hasFiles(event)) return;
		depth++;
		zone.dataset.dragging = '';
	});
	window.addEventListener('dragleave', () => {
		if (--depth <= 0) reset();
	});
	// Without this the browser would open a dropped file and the page would be lost.
	window.addEventListener('dragover', (event) => {
		if (hasFiles(event)) event.preventDefault();
	});
	window.addEventListener('drop', (event) => {
		if (!hasFiles(event)) return;
		event.preventDefault();
		reset();
		const files = [...(event.dataTransfer?.files ?? [])];
		if (files.length) handler(files);
	});
	document.addEventListener('paste', (event) => {
		const files = [...(event.clipboardData?.files ?? [])];
		if (!files.length) return;
		event.preventDefault();
		handler(files);
	});
}

const SAMPLE_TYPES: Record<string, string> = {
	pdf: 'application/pdf',
	jpg: 'image/jpeg',
	png: 'image/png',
	svg: 'image/svg+xml',
	mp4: 'video/mp4',
};

/** Fetch sample files from our own origin (precached, so they work offline) as `File`s. */
async function loadSamples(urls: string[]): Promise<File[]> {
	return Promise.all(
		urls.map(async (url) => {
			const response = await fetch(url);
			if (!response.ok) throw new Error(`${url}: ${response.status}`);
			const name = url.split('/').at(-1)!;
			const type = SAMPLE_TYPES[name.split('.').at(-1)!] ?? response.headers.get('content-type') ?? '';
			return new File([await response.blob()], name, { type });
		}),
	);
}

/** Read a file's bytes. */
export async function readBytes(file: Blob): Promise<Uint8Array> {
	return new Uint8Array(await file.arrayBuffer());
}

/** Wrap bytes in a Blob for `download()` or an object URL. */
export function toBlob(bytes: Uint8Array, type: string): Blob {
	return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
}

/** Wait for the browser to paint (e.g. a "Working…" message) before heavy synchronous work. */
export function nextFrame(): Promise<void> {
	return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}
