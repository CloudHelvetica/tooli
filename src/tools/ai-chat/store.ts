/**
 * Saved chats, in this browser's IndexedDB: the conversation, the text read from its files and its
 * pictures. Nothing is stored anywhere else.
 */
import type { Doc, Turn } from './logic';

export interface SavedImage {
	name: string;
	blob: Blob;
}

export interface Chat {
	id: string;
	title: string;
	updated: number;
	turns: Turn[];
	docs: Doc[];
	images: SavedImage[];
}

const DB = 'tooli-ai-chat';
const STORE = 'chats';

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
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

/** Every saved chat, most recent first. */
export async function listChats(): Promise<Chat[]> {
	const chats = await run<Chat[]>('readonly', (store) => store.getAll());
	return chats.sort((a, b) => b.updated - a.updated);
}

export async function saveChat(chat: Chat): Promise<void> {
	await run('readwrite', (store) => store.put(chat));
}

export async function deleteChat(id: string): Promise<void> {
	await run('readwrite', (store) => store.delete(id));
}

export async function deleteAllChats(): Promise<void> {
	await run('readwrite', (store) => store.clear());
}

export function newChatId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
