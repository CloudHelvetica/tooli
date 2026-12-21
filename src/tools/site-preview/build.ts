/**
 * Prepares a site for the preview frame: hands the frame every file, rewrites stylesheets and
 * JavaScript modules so they find each other in memory, and rewrites a page so everything it
 * loads comes from those in-memory files. Needs a browser (DOMParser).
 */
import {
	cssRefs,
	extension,
	looksLikeModule,
	MODULE_SCHEME,
	resolveRef,
	rewriteCss,
	rewriteModule,
	rewriteSrcset,
	VIRTUAL_ORIGIN,
} from './logic';
import frameSource from './frame.js?raw';

/** The site's files by path ("css/site.css"). */
export type Site = Map<string, Blob>;
/** Gives files to the frame and returns the address each one got there. */
export type Register = (files: [string, Blob][]) => Promise<string[]>;

const isScript = (path: string) => ['js', 'mjs'].includes(extension(path));

/**
 * The empty document the frame starts with. Its policy allows only in-memory files (and inline
 * code, which sites rely on) unless `internet` is on; the site's page is written into it later.
 */
export function frameDocument(internet: boolean): string {
	const sources = `data: blob: 'unsafe-inline' 'unsafe-eval'${internet ? ' http: https: ws: wss:' : ''}`;
	const script = frameSource.replace('__VIRTUAL_ORIGIN__', VIRTUAL_ORIGIN);
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src ${sources}"><script>${script}</script></head><body></body></html>`;
}

/**
 * Where a reference should point inside the frame: the in-memory file, or (when no such file
 * exists) its pretend address, which the frame reports as missing if the page really asks for it.
 * Undefined for other sites and same-page links, which are left as written.
 */
function addressOf(site: Site, urls: Map<string, string>, from: string, ref: string): string | undefined {
	const target = resolveRef(from, ref, (path) => site.has(path));
	if (target.kind === 'file') return `${urls.get(target.path) ?? ''}${target.hash}` || undefined;
	if (target.kind === 'missing')
		return `${VIRTUAL_ORIGIN}/${target.path.split('/').map(encodeURIComponent).join('/')}`;
	return undefined;
}

/** Give the frame every file. Returns the address of each by path. */
export async function prepare(site: Site, register: Register): Promise<Map<string, string>> {
	const urls = new Map<string, string>();
	const add = async (files: [string, Blob][]) => {
		if (!files.length) return;
		const made = await register(files);
		files.forEach(([path], index) => urls.set(path, made[index]!));
	};

	const scripts: string[] = [];
	const sheets: string[] = [];
	const plain: [string, Blob][] = [];
	for (const [path, blob] of site) {
		if (isScript(path)) scripts.push(path);
		else if (extension(path) === 'css') sheets.push(path);
		else plain.push([path, blob]);
	}
	await add(plain);

	// Modules name each other by site path (see the import map in buildPage), so order doesn't matter.
	await add(
		await Promise.all(
			scripts.map(async (path): Promise<[string, Blob]> => {
				const source = await site.get(path)!.text();
				if (!looksLikeModule(source)) return [path, site.get(path)!];
				const rewritten = rewriteModule(source, path, (specifier) => {
					const target = resolveRef(path, specifier, (p) => site.has(p));
					return target.kind === 'file' ? target.path : undefined;
				});
				return [path, new Blob([rewritten], { type: 'text/javascript' })];
			}),
		),
	);

	// A stylesheet holds the addresses of what it imports, so imported sheets go first.
	const done = new Set<string>();
	const sheet = async (path: string, stack: string[]): Promise<void> => {
		if (done.has(path) || stack.includes(path)) return;
		const css = await site.get(path)!.text();
		for (const { ref, imported } of cssRefs(css)) {
			const target = resolveRef(path, ref, (p) => site.has(p));
			if (imported && target.kind === 'file' && extension(target.path) === 'css') {
				await sheet(target.path, [...stack, path]);
			}
		}
		done.add(path);
		const rewritten = rewriteCss(css, (ref) => addressOf(site, urls, path, ref));
		await add([[path, new Blob([rewritten], { type: 'text/css' })]]);
	};
	for (const path of sheets) await sheet(path, []);
	return urls;
}

/** The HTML to show for `page`, with everything it loads pointed at the in-memory files. */
export async function buildPage(site: Site, page: string, urls: Map<string, string>): Promise<string> {
	const doc = new DOMParser().parseFromString(await site.get(page)!.text(), 'text/html');
	const address = (ref: string) => addressOf(site, urls, page, ref);
	const each = (selector: string, change: (element: Element) => void) =>
		doc.querySelectorAll(selector).forEach(change);
	const attribute = (selector: string, name: string) =>
		each(selector, (element) => {
			const next = address(element.getAttribute(name) ?? '');
			if (next) element.setAttribute(name, next);
		});

	// The preview sets its own base address and policy.
	each('base, meta[http-equiv="Content-Security-Policy" i]', (element) => element.remove());

	const imports: Record<string, string> = {};
	for (const path of site.keys()) if (isScript(path)) imports[`${MODULE_SCHEME}${path}`] = urls.get(path)!;
	each('script[type="importmap"]', (element) => {
		try {
			const own = JSON.parse(element.textContent ?? '').imports ?? {};
			for (const [name, target] of Object.entries(own))
				imports[name] = address(String(target)) ?? String(target);
		} catch {
			/* a broken import map is the site's problem; ours still works */
		}
		element.remove();
	});

	attribute(
		'img[src], script[src], source[src], audio[src], video[src], track[src], embed[src], input[src]',
		'src',
	);
	attribute('link[href]', 'href');
	attribute('video[poster]', 'poster');
	attribute('object[data]', 'data');
	attribute('image[href]', 'href');
	each('img[srcset], source[srcset]', (element) => {
		element.setAttribute('srcset', rewriteSrcset(element.getAttribute('srcset')!, address));
	});
	each('style', (element) => {
		element.textContent = rewriteCss(element.textContent ?? '', address);
	});
	each('[style*="url(" i]', (element) => {
		element.setAttribute('style', rewriteCss(element.getAttribute('style')!, address));
	});
	each('script[type="module"]:not([src])', (element) => {
		element.textContent = rewriteModule(element.textContent ?? '', page, (specifier) => {
			const target = resolveRef(page, specifier, (path) => site.has(path));
			return target.kind === 'file' ? target.path : undefined;
		});
	});

	const base = doc.createElement('base');
	const folder = page.split('/').slice(0, -1).map(encodeURIComponent).join('/');
	base.href = `${VIRTUAL_ORIGIN}/${folder ? `${folder}/` : ''}`;
	const map = doc.createElement('script');
	map.type = 'importmap';
	map.textContent = JSON.stringify({ imports }).replace(/</g, '\\u003c');
	doc.head.prepend(base, map);
	return `${doc.doctype ? '<!doctype html>' : ''}${doc.documentElement.outerHTML}`;
}
