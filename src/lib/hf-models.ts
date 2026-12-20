/**
 * Helpers for the AI tools whose models come from Hugging Face through Transformers.js, which
 * keeps every file it downloads in the Cache Storage cache below and reads it from there next time.
 *
 * Offline, one thing stops a saved model from loading: Transformers.js also asks for optional
 * files (a generation config, a chat template…) that the model may not have. Online those answer
 * 404 and are skipped, but they were never cached, so offline the request fails with a network
 * error that Transformers.js doesn't catch. `offlineFetch` turns that network error into a 404,
 * so optional files are skipped offline too. Use it only for a model that is saved (see
 * `fetchFor`): for one that isn't, a missing tokenizer file would then surface as a confusing error
 * instead of "Failed to fetch".
 */

export const MODEL_CACHE = 'transformers-cache';

/** Marks the "not found" answers made up by `offlineFetch`, to tell "offline" from a real 404. */
export const OFFLINE_STATUS_TEXT = 'Offline';

export async function offlineFetch(input: string | URL, init?: RequestInit): Promise<Response> {
	try {
		return await fetch(input, init);
	} catch (error) {
		if (init?.signal?.aborted) throw error;
		return new Response(null, { status: 404, statusText: OFFLINE_STATUS_TEXT });
	}
}

/**
 * Whether every one of `files` (paths inside the repository) is in the model cache, or, without
 * `files`, whether any of the repository's ONNX weights are.
 */
export async function modelFilesSaved(repo: string, files?: readonly string[]): Promise<boolean> {
	try {
		if (!(await caches.has(MODEL_CACHE))) return false;
		const keys = (await (await caches.open(MODEL_CACHE)).keys())
			.map((request) => request.url)
			.filter((url) => url.includes(`/${repo}/`));
		if (!files) return keys.some((url) => url.endsWith('.onnx'));
		return files.every((file) => keys.some((url) => url.endsWith(`/${file}`)));
	} catch {
		// Cache Storage unavailable, e.g. some private windows.
		return false;
	}
}

/** A readable message for a model that couldn't load, telling "offline" apart from other trouble. */
export function modelLoadError(message: string, online: boolean): string | undefined {
	if (
		!/failed to fetch|networkerror|load failed|could not locate file|not found|unauthorized|ERR_INTERNET/i.test(
			message,
		)
	) {
		return undefined;
	}
	return online
		? `The model could not be downloaded from Hugging Face. Check your connection and try again. (${message})`
		: 'You’re offline and this model isn’t saved on this device yet. Connect to the internet and load it once, or download it on the Use offline page, and it works offline from then on.';
}

/** The fetch for Transformers.js to use: `offlineFetch` once the model is saved, else the plain one. */
export function fetchFor(saved: boolean): typeof offlineFetch {
	return saved ? offlineFetch : (input, init) => fetch(input, init);
}
