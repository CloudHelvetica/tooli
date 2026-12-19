#!/usr/bin/env node
/**
 * Browser smoke test: serves ./dist and opens every page in headless Chromium,
 * failing on console errors, uncaught exceptions or missing page chrome.
 *
 *   npm run build && npm run test:e2e
 *
 * Needs Playwright (`npm i --no-save playwright && npx playwright install chromium`
 * if it is not already available on the machine).
 */
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist', import.meta.url));
const toolsDir = fileURLToPath(new URL('../src/tools', import.meta.url));
if (!existsSync(root)) {
	console.error('dist/ not found — run `npm run build` first.');
	process.exit(1);
}

const TYPES = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.wasm': 'application/wasm',
	'.webmanifest': 'application/manifest+json',
	'.png': 'image/png',
	'.css': 'text/css',
	'.svg': 'image/svg+xml',
	'.json': 'application/json',
	'.woff2': 'font/woff2',
	'.xml': 'application/xml',
	'.txt': 'text/plain',
};

const server = createServer((req, res) => {
	const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
	let file = join(root, path);
	if (!file.startsWith(root)) return res.writeHead(403).end();
	if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
	if (!existsSync(file)) return res.writeHead(404).end('not found');
	res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
	createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const context = await browser.newContext();
// Tools must work offline; block anything that is not our own server.
await context.route(
	(url) => url.origin !== origin,
	(route) => route.abort(),
);

const slugs = readdirSync(toolsDir).filter((d) => existsSync(join(toolsDir, d, 'meta.ts')));
const failures = [];

const pages = ['', 'dev', 'open', ...slugs];
for (const slug of pages) {
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (err) => errors.push(`uncaught: ${err.message}`));
	page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));
	const response = await page.goto(`${origin}/${slug}`, { waitUntil: 'load' });
	if (!response?.ok()) errors.push(`HTTP ${response?.status()}`);
	if ((await page.locator('h1').count()) < 1) errors.push('page has no <h1>');
	if (slugs.includes(slug)) {
		// Poke the first visible editable field so live handlers run at least once with input.
		// The UI kit's <Input> renders no type attribute, which also means "text". Hidden fields
		// (e.g. a timeline's before a file is open) would only make fill() wait for its timeout.
		const field = page
			.locator('main textarea:not([readonly]), main input[type=text], main input:not([type])')
			.filter({ visible: true })
			.first();
		if (await field.count()) await field.fill('Hello, Tooli! 123').catch(() => {});
		await page.waitForTimeout(150);
	}
	const label = `/${slug}`.padEnd(18);
	if (errors.length) {
		failures.push(slug);
		console.log(`✗ ${label} ${errors.join(' | ')}`);
	} else {
		console.log(`✓ ${label}`);
	}
	await page.close();
}

// Offline: once the service worker has installed, every page must load without the network.
{
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (err) => errors.push(`uncaught: ${err.message}`));
	page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));
	await page.goto(`${origin}/`);
	const ready = await page.evaluate(() =>
		Promise.race([
			navigator.serviceWorker.ready.then(() => true),
			new Promise((resolve) => setTimeout(() => resolve(false), 15000)),
		]),
	);
	if (!ready) errors.push('the service worker did not install');
	await context.setOffline(true);
	const offline = [];
	for (const slug of ready ? pages : []) {
		const response = await page.goto(`${origin}/${slug}`, { waitUntil: 'load' }).catch(() => null);
		if (!response?.ok() || (await page.locator('h1').count()) < 1) offline.push(`/${slug}`);
	}
	await context.setOffline(false);
	if (offline.length || errors.length) {
		failures.push('offline');
		console.log(`✗ offline            ${[...offline.map((p) => `${p} failed`), ...errors].join(' | ')}`);
	} else {
		console.log(`✓ offline            all ${pages.length} pages`);
	}
	await page.close();
}

await browser.close();
server.close();
if (failures.length) {
	console.error(`\n${failures.length} check(s) failed.`);
	process.exit(1);
}
console.log(`\nAll ${pages.length} pages OK, online and offline.`);
