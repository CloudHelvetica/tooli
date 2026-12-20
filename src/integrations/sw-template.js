/* Tooli's service worker. Built into dist/sw.js by ./service-worker.ts, which fills in the constants. */
// @ts-nocheck — a template, not a module: the build fills in the constants below.

const VERSION = '__VERSION__';
/** The site's base path, with a trailing slash. */
const BASE = '__BASE__';
/** Every page and asset of this version, relative to BASE. */
const PRECACHE = __PRECACHE__;
/** Large files cached on first use or from the "Use offline" page: path (relative to BASE) → hash. */
const ASSETS = __ASSETS__;
const CACHE = `tooli-${VERSION}`;
/** Keeps large files across deploys; same name and keys as src/lib/offline-packs.ts. */
const ASSET_CACHE = 'tooli-assets';
const assetKey = (path) => `${BASE}${path}?v=${ASSETS[path]}`;
/** Sent by the "Use offline" page, which caches its downloads itself. */
const DOWNLOAD_HEADER = 'x-tooli-offline';

self.addEventListener('install', (event) => {
	event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((path) => BASE + path))));
});

// A new version waits until every Tooli tab is closed, so an open page never mixes old and new files.
// Large files the new version still uses, unchanged, stay cached; the rest are dropped.
self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key.startsWith('tooli-') && key !== CACHE && key !== ASSET_CACHE) await caches.delete(key);
			}
			const assets = await caches.open(ASSET_CACHE);
			for (const request of await assets.keys()) {
				const url = new URL(request.url);
				if (ASSETS[url.pathname.slice(BASE.length)] !== url.searchParams.get('v')) {
					await assets.delete(request);
				}
			}
			await self.clients.claim();
		})(),
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
	if (request.headers.has(DOWNLOAD_HEADER)) return;
	if (request.method === 'POST' && url.pathname === `${BASE}open`) {
		event.respondWith(receiveShare(request));
	} else if (request.method === 'GET') {
		event.respondWith(respond(request, url));
	}
});

/** The cache keys a URL path can be stored under: pages live at `<path>/index.html`. */
function keysFor(path) {
	if (path.endsWith('/')) return [`${path}index.html`];
	return [path, `${path}/index.html`];
}

/** How long a page request may take before the cached copy is shown instead. */
const NETWORK_TIMEOUT = 3000;

async function cached(cache, path) {
	for (const key of keysFor(path)) {
		const hit = await cache.match(key);
		if (hit) return hit;
	}
	return undefined;
}

/**
 * Pages are network-first, so a deploy (a new tool, a fix) shows up on the next visit rather than
 * only once every Tooli tab has been closed. The cached copy is used offline or on a slow network.
 * Pages only reference hashed assets, so a fresh page never picks up an old file.
 */
async function respondToPage(request, url, cache) {
	const network = fetch(request).then(async (response) => {
		if (response.ok && !response.redirected) {
			await cache.put(keysFor(url.pathname)[0], response.clone());
		}
		return response;
	});
	network.catch(() => {}); // Answered from the cache already; a late failure is not an error.
	const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT));
	try {
		const first = await Promise.race([network, timeout]);
		if (first) return first;
		return (await cached(cache, url.pathname)) ?? (await network);
	} catch (error) {
		const hit = (await cached(cache, url.pathname)) ?? (await cache.match(`${BASE}404.html`));
		if (hit) return hit;
		throw error;
	}
}

async function respond(request, url) {
	const cache = await caches.open(CACHE);
	if (request.mode === 'navigate') return respondToPage(request, url, cache);
	for (const key of keysFor(url.pathname)) {
		const hit = await cache.match(key);
		if (hit) return hit;
	}
	// Large files (the HEIC decoder, models, the Linux image) are kept once they have been used.
	const path = url.pathname.slice(BASE.length);
	if (!(path in ASSETS)) return fetch(request);
	const assets = await caches.open(ASSET_CACHE);
	const hit = await assets.match(assetKey(path));
	if (hit) return hit;
	const response = await fetch(request);
	// A partial (range) response can't be cached.
	if (response.status === 200 && !request.headers.has('range')) {
		await assets.put(assetKey(path), response.clone());
	}
	return response;
}

/** Files shared to the installed app (Android share sheet) wait in IndexedDB for the /open page. */
async function receiveShare(request) {
	try {
		const data = await request.formData();
		const files = data.getAll('files').filter((item) => item instanceof File);
		await putHandoff(files);
	} catch {
		// Fall through: the chooser page explains that nothing arrived.
	}
	return Response.redirect(`${BASE}open?handoff`, 303);
}

// Same database as src/lib/handoff.ts.
function putHandoff(files) {
	return new Promise((resolve, reject) => {
		const open = indexedDB.open('tooli', 1);
		open.onupgradeneeded = () => open.result.createObjectStore('handoff');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction('handoff', 'readwrite');
			tx.objectStore('handoff').put(files, 'files');
			tx.oncomplete = () => {
				db.close();
				resolve();
			};
			tx.onerror = tx.onabort = () => {
				db.close();
				reject(tx.error);
			};
		};
	});
}
