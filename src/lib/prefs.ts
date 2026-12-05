/** Favourites and recently-used tools, stored in localStorage only. */

type ListName = 'favorites' | 'recent';
const key = (name: ListName) => `tooli:${name}`;

export function getList(name: ListName): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(key(name)) ?? '[]');
		return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

function setList(name: ListName, list: string[]): void {
	try {
		localStorage.setItem(key(name), JSON.stringify(list));
	} catch {
		/* storage disabled */
	}
}

/** Add or remove `slug`; returns whether it is now in the list. */
export function toggleInList(name: ListName, slug: string): boolean {
	const list = getList(name);
	const present = list.includes(slug);
	setList(name, present ? list.filter((s) => s !== slug) : [slug, ...list]);
	return !present;
}

export function pushRecent(slug: string, max = 6): void {
	setList('recent', [slug, ...getList('recent').filter((s) => s !== slug)].slice(0, max));
}
