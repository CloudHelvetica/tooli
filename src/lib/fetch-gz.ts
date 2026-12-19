/**
 * Fetches a gzipped file from this site and inflates it, reporting progress. For large
 * WebAssembly files that the build compresses ahead of time (see src/integrations/precompress.ts).
 * Works in pages and workers.
 */

/**
 * Downloads `url` and returns its contents inflated. `onProgress` gets the bytes received so far
 * and the download's size (0 if the server didn't say). If the server already undid the gzip
 * (Content-Encoding), the bytes are used as they arrive.
 */
export async function fetchGz(
	url: string,
	onProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
	const response = await fetch(url);
	if (!response.ok || !response.body)
		throw new Error(`${url.split('/').pop()} isn’t available in this copy of Tooli.`);
	const total = Number(response.headers.get('content-length')) || 0;
	const reader = response.body.getReader();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let loaded = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value as Uint8Array<ArrayBuffer>);
		loaded += value.length;
		onProgress?.(loaded, total);
	}
	const blob = new Blob(chunks);
	const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
	if (head[0] !== 0x1f || head[1] !== 0x8b) return blob.arrayBuffer();
	return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
