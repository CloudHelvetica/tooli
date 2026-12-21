/**
 * Runs inside the preview frame, before the site's own code. The frame is sandboxed with its own
 * throwaway origin, so the site can't reach Tooli's storage or caches, and a content security
 * policy keeps it off the internet unless that is switched on.
 *
 * The page that embeds the frame hands over every file of the site as a Blob. Here each gets a
 * blob: address, and the browser features a site uses to ask for files (fetch, XMLHttpRequest,
 * image and script addresses, workers) are pointed at those addresses. Loaded as text with ?raw,
 * so this file must stay plain JavaScript without imports.
 */
(() => {
	const ORIGIN = '__VIRTUAL_ORIGIN__';
	/** Site path → blob: address, and back. */
	const urls = new Map();
	const paths = new Map();
	const reported = new Set();
	let port;

	const send = (message) => {
		try {
			port?.postMessage(message);
		} catch {
			/* the embedding page has gone */
		}
	};
	const text = (value) => {
		if (value instanceof Error) return value.message || value.name;
		if (typeof value === 'string') return value;
		try {
			return JSON.stringify(value) ?? String(value);
		} catch {
			return String(value);
		}
	};

	/** The site path an address points at, or undefined when it points somewhere else. */
	const localPath = (value) => {
		let url;
		try {
			url = new URL(String(value), document.baseURI);
		} catch {
			return undefined;
		}
		if (url.origin !== ORIGIN) return undefined;
		const path = url.pathname.slice(1);
		try {
			return decodeURIComponent(path);
		} catch {
			return path;
		}
	};
	const find = (path) =>
		urls.get(path) ?? urls.get(path ? `${path.replace(/\/$/, '')}/index.html` : 'index.html');
	const missing = (path) => {
		if (reported.has(path)) return;
		reported.add(path);
		send({ type: 'missing', path });
	};
	/** The blob: address for a reference into the site; undefined for anything else. */
	const swap = (value) => {
		const path = localPath(value);
		if (path === undefined) return undefined;
		const found = find(path);
		if (!found) missing(path);
		return found;
	};

	// ---- Requests made from scripts -----------------------------------------------------------

	const realFetch = window.fetch.bind(window);
	window.fetch = (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const path = localPath(request ? request.url : input);
		if (path === undefined) return realFetch(input, init);
		const found = find(path);
		if (!found) {
			missing(path);
			return Promise.resolve(new Response('Not found', { status: 404, statusText: 'Not Found' }));
		}
		return realFetch(found, { signal: init?.signal ?? request?.signal });
	};

	const open = XMLHttpRequest.prototype.open;
	XMLHttpRequest.prototype.open = function (method, url, ...rest) {
		return open.call(this, method, swap(url) ?? url, ...rest);
	};

	const RealWorker = window.Worker;
	if (RealWorker) {
		window.Worker = function Worker(url, options) {
			return new RealWorker(swap(url) ?? url, options);
		};
		window.Worker.prototype = RealWorker.prototype;
	}

	// ---- Addresses set on elements ------------------------------------------------------------

	const patch = (proto, name) => {
		const descriptor = Object.getOwnPropertyDescriptor(proto, name);
		if (!descriptor?.set) return;
		Object.defineProperty(proto, name, {
			...descriptor,
			set(value) {
				descriptor.set.call(this, swap(value) ?? value);
			},
		});
	};
	patch(HTMLImageElement.prototype, 'src');
	patch(HTMLScriptElement.prototype, 'src');
	patch(HTMLSourceElement.prototype, 'src');
	patch(HTMLMediaElement.prototype, 'src');
	patch(HTMLVideoElement.prototype, 'poster');
	patch(HTMLLinkElement.prototype, 'href');

	const LOADS = 'img, source, audio, video, script, link, track, embed';
	const setAttribute = Element.prototype.setAttribute;
	Element.prototype.setAttribute = function (name, value) {
		const key = String(name).toLowerCase();
		if (
			(key === 'src' || key === 'poster' || (key === 'href' && this.localName === 'link')) &&
			this.matches(LOADS)
		) {
			value = swap(value) ?? value;
		}
		return setAttribute.call(this, name, value);
	};

	/** Elements written as HTML text (innerHTML) skip the setters above, so fix them as they appear. */
	const fix = (element) => {
		for (const name of ['src', 'poster', 'href']) {
			if (name === 'href' && element.localName !== 'link') continue;
			const value = element.getAttribute(name);
			if (!value) continue;
			const path = localPath(value);
			const found = path === undefined ? undefined : find(path);
			if (found) setAttribute.call(element, name, found);
		}
	};
	const watch = () => {
		new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (node.nodeType !== 1) continue;
					if (node.matches(LOADS)) fix(node);
					node.querySelectorAll(LOADS).forEach(fix);
				}
			}
		}).observe(document, { childList: true, subtree: true });
	};

	// ---- Things a page expects that a sandboxed frame lacks -----------------------------------

	const memoryStorage = () => {
		const data = new Map();
		return {
			getItem: (key) => (data.has(String(key)) ? data.get(String(key)) : null),
			setItem: (key, value) => void data.set(String(key), String(value)),
			removeItem: (key) => void data.delete(String(key)),
			clear: () => data.clear(),
			key: (index) => [...data.keys()][index] ?? null,
			get length() {
				return data.size;
			},
		};
	};
	for (const name of ['localStorage', 'sessionStorage']) {
		try {
			void window[name];
		} catch {
			Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
		}
	}
	try {
		void document.cookie;
	} catch {
		Object.defineProperty(document, 'cookie', { get: () => '', set() {}, configurable: true });
	}
	// The frame's own address can't be changed to a page of the site; keep routers from crashing.
	for (const name of ['pushState', 'replaceState']) {
		const real = history[name];
		history[name] = function (state, title, url) {
			try {
				return real.call(this, state, title, url);
			} catch {
				try {
					return real.call(this, state, title);
				} catch {
					return undefined;
				}
			}
		};
	}

	const consoleError = console.error;
	console.error = (...args) => {
		send({ type: 'error', text: args.map(text).join(' ').slice(0, 500) });
		consoleError.apply(console, args);
	};

	// ---- Reporting and navigation -------------------------------------------------------------

	const jump = (hash) => {
		let id = hash.slice(1);
		try {
			id = decodeURIComponent(id);
		} catch {
			/* use it as written */
		}
		const target = id
			? (document.getElementById(id) ?? document.getElementsByName(id)[0])
			: document.documentElement;
		target?.scrollIntoView();
	};

	/** document.open() drops every listener, so these are added again for each page. */
	const listen = (hash) => {
		// Capturing, to also hear about images, scripts and stylesheets that failed to load.
		window.addEventListener(
			'error',
			(event) => {
				if (!(event.target instanceof Element)) return;
				const path = localPath(event.target.getAttribute('src') ?? event.target.getAttribute('href') ?? '');
				if (path !== undefined && !find(path)) missing(path);
			},
			true,
		);
		window.addEventListener('error', (event) => {
			if (!event.message) return;
			const file = paths.get(event.filename);
			send({
				type: 'error',
				text: `${event.message}${file ? ` (${file}, line ${event.lineno})` : ''}`.slice(0, 500),
			});
		});
		window.addEventListener('unhandledrejection', (event) => {
			send({ type: 'error', text: `Unhandled promise rejection: ${text(event.reason)}`.slice(0, 500) });
		});
		document.addEventListener('securitypolicyviolation', (event) => {
			const path = localPath(event.blockedURI);
			if (path !== undefined) {
				if (!find(path)) missing(path);
			} else if (/^(https?|wss?):/.test(event.blockedURI)) {
				send({ type: 'blocked', url: event.blockedURI.slice(0, 300) });
			}
		});
		// After the site's own handlers, so links a script already handled are left alone.
		window.addEventListener('click', (event) => {
			const link = event.target instanceof Element ? event.target.closest('a[href], area[href]') : null;
			if (!link || event.defaultPrevented || event.button !== 0) return;
			const href = link.getAttribute('href');
			if (/^javascript:/i.test(href)) return;
			event.preventDefault();
			if (href.startsWith('#')) jump(href);
			else send({ type: 'navigate', href: link.href });
		});
		window.addEventListener('submit', (event) => {
			if (event.defaultPrevented) return;
			event.preventDefault();
			send({ type: 'form' });
		});
		window.addEventListener('pagehide', () => send({ type: 'left' }));
		window.addEventListener('load', () => {
			send({ type: 'loaded', title: document.title.slice(0, 200) });
			if (hash) jump(hash);
		});
		watch();
	};

	const render = (html, hash) => {
		document.open();
		listen(hash);
		document.write(html);
		document.close();
	};

	const audit = async (source) => {
		try {
			if (!window.axe) (0, eval)(source);
			const results = await window.axe.run(document, { resultTypes: ['violations', 'incomplete'] });
			send({
				type: 'audited',
				violations: JSON.parse(JSON.stringify(results.violations)),
				incomplete: results.incomplete.length,
			});
		} catch (error) {
			send({ type: 'audited', error: text(error) });
		}
	};

	let marked;
	const highlight = (selector) => {
		let element;
		try {
			element = document.querySelector(selector);
		} catch {
			/* not a selector this document understands */
		}
		if (!element) return send({ type: 'highlighted', found: false });
		marked?.();
		const before = [element.style.outline, element.style.outlineOffset];
		element.style.outline = '3px solid #e11d48';
		element.style.outlineOffset = '2px';
		element.scrollIntoView({ block: 'center' });
		const restore = () => {
			[element.style.outline, element.style.outlineOffset] = before;
			if (marked === restore) marked = undefined;
		};
		marked = restore;
		setTimeout(restore, 4000);
		send({ type: 'highlighted', found: true });
	};

	window.addEventListener(
		'message',
		(event) => {
			if (event.source !== window.parent || !event.ports[0]) return;
			port = event.ports[0];
			port.onmessage = ({ data }) => {
				if (data.type === 'register') {
					const made = data.files.map(([path, blob]) => {
						const url = URL.createObjectURL(blob);
						urls.set(path, url);
						paths.set(url, path);
						return url;
					});
					send({ type: 'registered', id: data.id, urls: made });
				} else if (data.type === 'render') render(data.html, data.hash);
				else if (data.type === 'audit') audit(data.source);
				else if (data.type === 'highlight') highlight(data.selector);
			};
		},
		{ once: true },
	);
})();
