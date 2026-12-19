import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Download `url` to `file` unless it is already there, checking it against `expected` (SHA-256). */
export async function download(url: string, expected: string, file: string, log: (message: string) => void) {
	if (existsSync(file) && sha256(readFileSync(file)) === expected) return;
	log(`downloading ${url}`);
	const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	const data = new Uint8Array(await response.arrayBuffer());
	const actual = sha256(data);
	// An empty checksum is only for adding a new download: the build logs the one to pin.
	if (!expected) log(`${url} has SHA-256 ${actual}; pin it`);
	else if (actual !== expected) throw new Error(`${url}: checksum ${actual} does not match ${expected}`);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, data);
}
