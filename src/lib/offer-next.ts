/**
 * "Continue with another tool" on the page: fills `<NextTools />` with the tools that can open the
 * files this tool has just made, and hands the files to the one picked through IndexedDB, as "Open
 * with Tooli" does (~/lib/handoff). The next tool's `onFiles()` handler receives them exactly as if
 * they had been dropped on it. Browser only.
 *
 *   offerNext([{ name: 'merged.pdf', data: bytes, type: 'application/pdf' }]);
 *   hideNext(); // when the result no longer matches the input or settings
 */
import { typeOf, type FileLike } from './accepts';
import { $, toast } from './dom';
import { HANDOFF_PARAM, putHandoff } from './handoff';
import { describeFiles, nextTools } from './next-tools';

/** A file a tool has made. Without `type`, it is taken from the Blob or guessed from the name. */
export interface Output {
	name: string;
	data: Uint8Array | Blob;
	type?: string;
}

export interface OfferOptions {
	/** Tools to leave out besides this page's own. */
	exclude?: string | readonly string[];
}

const ID = 'next-tools';
let offered: readonly (File | Output)[] = [];
let leaving = false;
let wired = false;

const isOutput = (item: File | Output): item is Output => 'data' in item;

function describe(item: File | Output): FileLike {
	if (!isOutput(item)) return { name: item.name, type: typeOf(item) };
	const type = item.type || (item.data instanceof Blob ? item.data.type : '');
	return { name: item.name, type: typeOf({ name: item.name, type }) };
}

function toFile(item: File | Output): File {
	if (!isOutput(item)) return item;
	const data = item.data instanceof Blob ? item.data : (item.data as Uint8Array<ArrayBuffer>);
	return new File([data], item.name, { type: describe(item).type, lastModified: Date.now() });
}

function wire(section: HTMLElement): void {
	if (wired) return;
	wired = true;
	const more = section.querySelector<HTMLButtonElement>('[data-next-more]')!;
	more.addEventListener('click', () => {
		const open = more.getAttribute('aria-expanded') !== 'true';
		setExpanded(section, open);
		if (open) section.querySelector<HTMLElement>('li[data-extra] a')?.focus();
	});
	section.addEventListener('click', (event) => {
		const link = (event.target as Element).closest<HTMLAnchorElement>('li[data-slug] a[href]');
		// Modified clicks open the tool in a new tab, empty, as links normally do.
		if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		if (leaving || !offered.length) return;
		leaving = true;
		putHandoff(offered.map(toFile))
			.then(() => {
				location.href = `${link.href}${link.search ? '&' : '?'}${HANDOFF_PARAM}`;
			})
			.catch(() => {
				leaving = false;
				toast("Couldn't pass the file on. Download it, then open it in the other tool.");
			});
	});
	// Coming back with the Back button restores this page as it was left.
	window.addEventListener('pageshow', () => (leaving = false));
}

function setExpanded(section: HTMLElement, open: boolean): void {
	const more = section.querySelector<HTMLButtonElement>('[data-next-more]')!;
	const extras = section.querySelectorAll<HTMLElement>('li[data-extra]');
	more.setAttribute('aria-expanded', String(open));
	section.querySelector('[data-next-more-label]')!.textContent = open ? 'Fewer' : `${extras.length} more`;
	for (const item of extras) item.hidden = !open;
}

/**
 * Offer to open `outputs` in the other tools that accept them, most useful first. Replaces any
 * earlier offer; with no outputs (or none another tool opens), hides the offer.
 */
export function offerNext(outputs: readonly (File | Output)[], options: OfferOptions = {}): void {
	const section = $(ID);
	wire(section);
	const own = document.querySelector<HTMLElement>('main[data-tool]')?.dataset.tool;
	const exclude = [...(own ? [own] : []), ...[options.exclude ?? []].flat()];
	const files = outputs.map(describe);
	const rows = [...section.querySelectorAll<HTMLElement>('li[data-slug]')].map((row) => ({
		row,
		slug: row.dataset.slug!,
		accepts: JSON.parse(row.dataset.accepts!) as string[],
		multiple: row.dataset.multiple !== undefined,
	}));
	const { shown, more } = nextTools(rows, files, { exclude });
	if (!shown.length) return hideNext();

	offered = [...outputs];
	section.querySelector('[data-next-what]')!.textContent = describeFiles(files);
	const list = section.querySelector<HTMLElement>('[data-next-list]')!;
	const moreItem = section.querySelector<HTMLElement>('[data-next-more-item]')!;
	for (const { row } of rows) {
		row.hidden = true;
		delete row.dataset.extra;
	}
	for (const { row } of shown) row.hidden = false;
	for (const { row } of more) row.dataset.extra = '';
	list.append(...shown.map(({ row }) => row), ...more.map(({ row }) => row), moreItem);
	moreItem.hidden = more.length === 0;
	setExpanded(section, false);
	section.hidden = false;
}

/** Withdraw the offer, e.g. when the result no longer matches the input or settings. */
export function hideNext(): void {
	$(ID).hidden = true;
	offered = [];
}
