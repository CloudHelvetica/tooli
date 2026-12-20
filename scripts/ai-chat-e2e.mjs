#!/usr/bin/env node
/**
 * Browser tests for AI Chat with Files: the page's whole flow (loading, sending, progress,
 * stopping, files and citations, running out of memory, saved chats) with a stand-in for the
 * model worker, since real models are gigabytes from Hugging Face. The stand-in answers the same
 * messages as src/tools/ai-chat/worker.ts, with delays, so timing bugs show up.
 *
 *   npm run build && npm run test:ai-chat
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist', import.meta.url));
if (!existsSync(root)) {
	console.error('dist/ not found — run `npm run build` first.');
	process.exit(1);
}
const TYPES = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.css': 'text/css',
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

/** The stand-in worker. `CONFIG` is replaced per test. */
const STUB = `
const CONFIG = __CONFIG__;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let loads = 0;
let loaded = false;
let loading;
let stopped = false;
const post = (m) => self.postMessage(m);
async function load(req) {
	while (loading) await loading;
	if (loaded) return { device: 'wasm', vision: false };
	loading = (async () => {
		loads++;
		for (let i = 1; i <= 5; i++) {
			post({ id: req.id, status: 'Downloading Qwen3.5 0.8B… ' + i * 130 + ' of 650 MB', fraction: i / 5 });
			await sleep(CONFIG.loadMs / 5);
		}
		loaded = true;
	})();
	await loading;
	loading = undefined;
	return { device: 'wasm', vision: false };
}
async function generate(req) {
	while (loading) await loading;
	if (!loaded) throw new Error("can't access property \\"inputNames\\", e is undefined");
	const prompt = req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\\n');
	if (CONFIG.oomAbove && prompt.length > CONFIG.oomAbove)
		throw new Error('failed to call OrtRun(). ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc');
	stopped = false;
	post({ id: req.id, status: 'Reading 1,024 of 2,000 tokens…', fraction: 0.5 });
	await sleep(CONFIG.readMs);
	const cited = prompt.split(/\\n\\n(?=\\[\\d+\\] \\()/).find((p) => p.includes('ninety'));
	const n = cited?.match(/^\\[(\\d+)\\]/)?.[1];
	const words = ('The notice period is ninety days' + (n ? ' [' + n + ']' : '') + '. loads=' + loads + ' chars=' + prompt.length).split(' ');
	let text = '';
	for (const [i, word] of words.entries()) {
		if (stopped) break;
		const delta = (i ? ' ' : '') + word;
		text += delta;
		post({ id: req.id, delta, tokens: i + 1 });
		await sleep(CONFIG.wordMs);
	}
	return { text, promptTokens: Math.round(prompt.length / 3), newTokens: words.length, seconds: 1, stopped };
}
self.onmessage = async ({ data }) => {
	if (data.type === 'stop') { stopped = true; return; }
	try {
		const result = data.type === 'load' ? await load(data) : data.type === 'generate' ? await generate(data) : true;
		post({ id: data.id, ok: true, result });
	} catch (error) {
		post({ id: data.id, ok: false, error: error.message });
	}
};`;

const LONG = Array.from({ length: 300 }, (_, i) =>
	i === 180
		? 'The termination notice period in this agreement is ninety days, given in writing.'
		: `Paragraph ${i} talks about quarterly revenue, the customer service team and market growth in general terms.`,
).join('\n\n');

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const failures = [];

async function open(config = {}) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		viewport: { width: 1200, height: 1000 },
		...(config.userAgent ? { userAgent: config.userAgent } : {}),
	});
	await context.route(
		(url) => url.origin !== origin,
		(route) => route.abort(),
	);
	const stub = STUB.replace(
		'__CONFIG__',
		JSON.stringify({ loadMs: 800, readMs: 200, wordMs: 40, ...config }),
	);
	await context.route(/\/_astro\/worker-[^/]+\.js$/, (route) => {
		const file = join(root, new URL(route.request().url()).pathname);
		// Only the chat's worker (the others, e.g. the PII Redactor's, stay real).
		if (readFileSync(file, 'utf8').includes('Qwen3.5-0.8B')) {
			return route.fulfill({ contentType: 'text/javascript', body: stub });
		}
		return route.continue();
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (err) => errors.push(`uncaught: ${err.message}`));
	page.on('console', (msg) => msg.type() === 'error' && errors.push(`console: ${msg.text()}`));
	await page.goto(`${origin}/ai-chat`);
	await page.waitForFunction(() => document.getElementById('chats')?.options.length);
	return { page, context, errors };
}

const lastAnswer = (page) => page.locator('.msg-ai .body').last();
const answered = (page, n = 1) =>
	page.waitForFunction((n) => document.querySelectorAll('.msg-ai .meta').length >= n, n, { timeout: 20_000 });

async function ask(page, question) {
	await page.fill('#question', question);
	await page.press('#question', 'Enter');
}

async function test(name, fn) {
	const { page, context, errors } = await open(fn.config);
	try {
		await fn(page, context);
		const shown = (await page.locator('#error').isVisible()) ? await page.textContent('#error') : '';
		if (shown && !fn.expectError) throw new Error(`error shown: ${shown.trim()}`);
		if (errors.length) throw new Error(errors.join(' | '));
		console.log(`✓ ${name}`);
	} catch (error) {
		failures.push(name);
		console.log(`✗ ${name}: ${error.message}`);
	} finally {
		await context.close();
	}
}

function expect(condition, message) {
	if (!condition) throw new Error(message);
}

await test('Send while the model is still loading waits for that one load', async (page) => {
	await page.click('#load');
	expect(await page.isDisabled('#model'), 'the model choice should be locked while loading');
	await ask(page, 'Hello?');
	const status = page.locator('.msg-ai .status');
	await status.waitFor({ state: 'visible' });
	expect(/Downloading|Loading/.test(await status.innerText()), 'the answer should show the download');
	await answered(page);
	const text = await lastAnswer(page).innerText();
	expect(text.includes('loads=1'), `the model loaded more than once: ${text}`);
	expect(!(await page.isDisabled('#model')), 'the model choice should unlock afterwards');
	expect((await page.textContent('#load-label')).trim() === 'Load model', 'the Load button should reset');
});

await test('The first message loads the model and shows progress in the chat', async (page) => {
	await ask(page, 'Hello?');
	const seen = new Set();
	while (!(await page.locator('.msg-ai .meta').count())) {
		const status = page.locator('.msg-ai .status:not([hidden])');
		if (await status.count()) seen.add((await status.innerText().catch(() => '')).split('\n')[0]);
		await page.waitForTimeout(50);
	}
	const all = [...seen].join(' / ');
	expect(/Downloading/.test(all), `no download progress in the chat: ${all}`);
	expect(/Reading/.test(all), `no reading progress in the chat: ${all}`);
	expect(
		(await page.locator('.msg-ai .status:not([hidden])').count()) === 0,
		'the status should go once answered',
	);
});

await test('Stop ends the answer and keeps what was written', async (page) => {
	await ask(page, 'Hello?');
	await page.locator('.msg-ai .body').filter({ hasText: 'notice' }).waitFor();
	// The page scrolls as words arrive, so Playwright never sees the button as "stable".
	await page.locator('#stop').dispatchEvent('click');
	await answered(page);
	expect((await lastAnswer(page).innerText()).includes('(Stopped.)'), 'the answer should say it was stopped');
	expect(await page.isVisible('#send'), 'Send should come back');
});
await test('Stop while the model loads cancels the question', async (page) => {
	await ask(page, 'Hello?');
	await page.locator('.msg-ai .status').waitFor();
	await page.locator('#stop').dispatchEvent('click');
	await page.waitForFunction(() => !document.querySelector('.msg-ai'));
	expect(await page.isVisible('#send'), 'Send should come back');
});

const firefoxNote = async (page) => {
	// Headless Chromium has no WebGPU adapter, like Firefox on Linux.
	await page.locator('#gpu-note').waitFor();
	const text = await page.textContent('#gpu-note');
	expect(text.includes('dom.webgpu.enabled'), `no Firefox advice: ${text}`);
};
firefoxNote.config = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0' };
await test('Without WebGPU, explains why it is slow and how to fix it', firefoxNote);

await test('Files: finds the passage and cites it', async (page) => {
	await page.setInputFiles('#drop-input', {
		name: 'contract.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from(LONG),
	});
	await page.waitForFunction(() => document.querySelectorAll('#files li').length === 1);
	await ask(page, 'How long is the termination notice period?');
	await answered(page);
	const cite = page.locator('.msg-ai .cite');
	expect((await cite.count()) === 1, 'the answer should have a citation button');
	await cite.first().dispatchEvent('click');
	expect(
		await page.locator('details.sources').evaluate((d) => d.open),
		'the citation should open the sources',
	);
	expect(
		(await page.locator('details.sources li[data-cited]').innerText()).includes('ninety days'),
		'the cited passage should be the right one',
	);
});

const oom = async (page) => {
	await page.selectOption('#context', '16384');
	await page.setInputFiles('#drop-input', {
		name: 'contract.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from(LONG),
	});
	await page.waitForFunction(() => document.querySelectorAll('#files li').length === 1);
	await ask(page, 'Summarise this');
	await answered(page);
	const meta = await page.locator('.msg-ai .meta').last().innerText();
	expect(/context lowered to 8K tokens/.test(meta), `should retry with less context: ${meta}`);
};
oom.config = { oomAbove: 30_000 };
await test('Out of memory: tries again with half the context', oom);

await test('Chats are saved and come back after a reload', async (page) => {
	await ask(page, 'Remember me');
	await answered(page);
	await page.reload();
	await page.waitForFunction(() => document.getElementById('chats').options.length >= 2);
	await page.selectOption('#chats', { label: 'Remember me' });
	await page.waitForFunction(() => document.querySelectorAll('.msg').length === 2);
});

await browser.close();
server.close();
if (failures.length) {
	console.error(`\n${failures.length} AI Chat test(s) failed.`);
	process.exit(1);
}
console.log('\nAll AI Chat tests passed.');
