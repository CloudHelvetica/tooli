/**
 * Passes files from one page to the next, e.g. from the "Open with Tooli" chooser to a tool.
 * Files wait in IndexedDB only until the next page takes them, so nothing lingers on the device.
 *
 * The service worker (src/integrations/sw-template.js) writes shared files into the same store:
 * keep DB, STORE and KEY in step with it.
 */
const DB = 'tooli';
const STORE = 'handoff';
const KEY = 'files';

/** Query parameter that tells a page files are waiting for it. */
export const HANDOFF_PARAM = 'handoff';

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const db = await open();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const request = work(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(request.result);
			tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
		});
	} finally {
		db.close();
	}
}

/** Leave files for the next page. */
export async function putHandoff(files: readonly File[]): Promise<void> {
	await run('readwrite', (store) => store.put([...files], KEY));
}

/** Take the waiting files, if any, and remove them from storage. */
export async function takeHandoff(): Promise<File[]> {
	const files = await run<File[] | undefined>('readonly', (store) => store.get(KEY));
	await run('readwrite', (store) => store.delete(KEY));
	return (files ?? []).filter((file) => file instanceof Blob);
}

/** Whether this page was opened with files waiting (`?handoff`). Removes the flag from the address. */
export function consumeHandoffFlag(): boolean {
	const params = new URLSearchParams(location.search);
	if (!params.has(HANDOFF_PARAM)) return false;
	params.delete(HANDOFF_PARAM);
	const query = params.toString();
	history.replaceState(history.state, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
	return true;
}
