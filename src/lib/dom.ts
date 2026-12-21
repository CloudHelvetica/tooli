/**
 * Tiny browser helpers shared by every tool. No framework: tools are plain
 * TypeScript modules that wire DOM elements (by id) to pure logic functions.
 */

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Get an element by id, throwing a helpful error when it is missing. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
	const el = document.getElementById(id);
	if (!el) throw new Error(`Element #${id} not found`);
	return el as T;
}

/** Read the value of an input / textarea / select. */
export function val(id: string): string {
	return $<Field>(id).value;
}

/** Set the value of an input / textarea / select (or textContent of anything else). */
export function setVal(id: string, value: string): void {
	const el = $(id);
	if ('value' in el) (el as Field).value = value;
	else el.textContent = value;
}

/** Whether a checkbox is ticked. */
export function checked(id: string): boolean {
	return $<HTMLInputElement>(id).checked;
}

export function on<K extends keyof HTMLElementEventMap>(
	id: string,
	event: K,
	handler: (e: HTMLElementEventMap[K]) => void,
): void {
	$(id).addEventListener(event, handler);
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return (...args: A) => {
		clearTimeout(timer);
		timer = setTimeout(() => fn(...args), ms);
	};
}

/**
 * Re-run `fn` whenever any of the given fields change, and once right away.
 * This is what makes tools feel instant — no submit buttons needed.
 */
export function live(ids: string[], fn: () => void, opts: { debounce?: number } = {}): void {
	const run = opts.debounce ? debounce(fn, opts.debounce) : fn;
	for (const id of ids) {
		const el = $(id);
		el.addEventListener('input', run);
		el.addEventListener('change', run);
	}
	fn();
}

/** Show a message in a `<Notice>` (default id: "error"). */
export function showError(message: string, id = 'error'): void {
	const el = $(id);
	const body = el.querySelector('[data-notice-body]') ?? el;
	body.textContent = message;
	el.hidden = false;
}

export function clearError(id = 'error'): void {
	$(id).hidden = true;
}

/**
 * Run `fn`; on throw show the error message in the Notice, otherwise clear it.
 * Returns the result, or `undefined` if it threw.
 */
export function attempt<T>(fn: () => T, errorId = 'error'): T | undefined {
	try {
		const result = fn();
		clearError(errorId);
		return result;
	} catch (err) {
		showError(err instanceof Error ? err.message : String(err), errorId);
		return undefined;
	}
}

/**
 * Remember field values between visits (localStorage, never leaves the browser).
 * Call before `live()` so restored values are picked up on first run.
 */
export function persist(slug: string, ids: string[]): void {
	const key = `tooli:state:${slug}`;
	let saved: Record<string, string | boolean> = {};
	try {
		saved = JSON.parse(localStorage.getItem(key) ?? '{}');
	} catch {
		/* ignore corrupt state */
	}
	const fields = ids.map((id) => $<Field>(id));
	for (const el of fields) {
		const v = saved[el.id];
		if (v === undefined) continue;
		if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(v);
		else el.value = String(v);
	}
	const saveNow = () => {
		const state: Record<string, string | boolean> = {};
		for (const el of fields) {
			state[el.id] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
		}
		try {
			localStorage.setItem(key, JSON.stringify(state));
		} catch {
			/* storage full or disabled */
		}
	};
	const saveSoon = debounce(saveNow, 300);
	for (const el of fields) {
		el.addEventListener('input', saveSoon);
		el.addEventListener('change', saveNow);
	}
	// Don't lose a change made just before navigating away.
	window.addEventListener('pagehide', saveNow);
}

/** Brief confirmation message at the bottom of the screen. */
export function toast(message: string): void {
	let el = document.getElementById('toast');
	if (!el) {
		el = document.createElement('div');
		el.id = 'toast';
		el.className = 'toast';
		el.setAttribute('role', 'status');
		document.body.append(el);
	}
	el.textContent = message;
	el.classList.add('toast-visible');
	clearTimeout((el as HTMLElement & { _t?: number })._t);
	(el as HTMLElement & { _t?: number })._t = window.setTimeout(
		() => el.classList.remove('toast-visible'),
		1600,
	);
}

export async function copyText(text: string, message = 'Copied'): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		toast(message);
	} catch {
		toast('Copy failed — select and copy manually');
	}
}

/** Offer `content` as a file download. */
export function download(filename: string, content: string | Blob, mime = 'text/plain'): void {
	const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = filename;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Build an element: `h('td', 'mono text-muted', text)`. The second argument is a class string or
 * an object of properties and attributes; the rest are children. Strings become text nodes, so
 * user input is never parsed as HTML.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props?: string | Record<string, string | number | boolean | undefined> | null,
	...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	if (typeof props === 'string') el.className = props;
	else if (props) {
		for (const [key, value] of Object.entries(props)) {
			if (value === undefined || value === false) continue;
			if (key === 'class') el.className = String(value);
			else if (key === 'text') el.textContent = String(value);
			else el.setAttribute(key, value === true ? '' : String(value));
		}
	}
	for (const child of children) if (child || child === '') el.append(child);
	return el;
}
