/**
 * Behaviour for `<FileList id="…">`: an ordered list of files the user can reorder with the
 * arrow buttons or by dragging, and remove. Keyboard focus follows the moved item.
 */
import { $ } from './dom';

export interface FileListItem {
	id: number;
	name: string;
}

export interface FileListOptions<T extends FileListItem> {
	/** The line under the name, e.g. "3 pages · 1.2 MB". */
	detail(item: T): string;
	/** Fill in the row's slot content, e.g. a thumbnail. Call `refresh` to redraw the detail line. */
	decorate?(row: HTMLElement, item: T, refresh: () => void): void;
	/** After every change, with the items in their new order. */
	onChange?(items: readonly T[]): void;
	/** For each item removed, e.g. to revoke its object URL. */
	onRemove?(item: T): void;
	/** While this returns true (e.g. during a merge), the list can't be changed. */
	locked?(): boolean;
	/** Id of the element to focus when the last item is removed. */
	emptyFocus?: string;
}

export interface FileList<T extends FileListItem> {
	readonly items: readonly T[];
	add(items: readonly T[]): void;
	clear(): void;
}

/** A copy of `items` with the item at `from` moved to index `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
	const copy = [...items];
	if (from < 0 || from >= copy.length) return copy;
	const [item] = copy.splice(from, 1);
	copy.splice(Math.max(0, Math.min(to, copy.length)), 0, item!);
	return copy;
}

const LABELS: Record<string, string> = { up: 'Move up', down: 'Move down', remove: 'Remove' };
const DRAG_TYPE = 'application/x-tooli-row';

export function fileList<T extends FileListItem>(id: string, options: FileListOptions<T>): FileList<T> {
	const list = $(id);
	const template = $<HTMLTemplateElement>(`${id}-row`);
	let items: T[] = [];
	const locked = () => options.locked?.() ?? false;

	function focusButton(itemId: number, action: string): void {
		const selector = (name: string) => `[data-id="${itemId}"][data-action="${name}"]`;
		const other = action === 'up' ? 'down' : 'up';
		const target =
			list.querySelector<HTMLButtonElement>(`${selector(action)}:not(:disabled)`) ??
			list.querySelector<HTMLButtonElement>(selector(other));
		target?.focus();
	}

	function render(): void {
		list.replaceChildren(
			...items.map((item, index) => {
				const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
				row.dataset.id = String(item.id);
				row.querySelector('[data-index]')!.textContent = String(index + 1);
				row.querySelector('[data-name]')!.textContent = item.name;
				const detail = row.querySelector('[data-detail]')!;
				const refresh = () => (detail.textContent = options.detail(item));
				refresh();
				options.decorate?.(row, item, refresh);
				for (const button of row.querySelectorAll<HTMLButtonElement>('[data-action]')) {
					const action = button.dataset.action!;
					button.dataset.id = String(item.id);
					button.title = LABELS[action]!;
					button.setAttribute('aria-label', `${LABELS[action]}: ${item.name}`);
					if (action === 'up') button.disabled = index === 0;
					if (action === 'down') button.disabled = index === items.length - 1;
				}
				return row;
			}),
		);
		options.onChange?.(items);
	}

	function remove(index: number): void {
		const [item] = items.splice(index, 1);
		options.onRemove?.(item!);
		render();
		const next = items[Math.min(index, items.length - 1)];
		if (next) list.querySelector<HTMLButtonElement>(`[data-id="${next.id}"][data-action="remove"]`)?.focus();
		else if (options.emptyFocus) $(options.emptyFocus).focus();
	}

	list.addEventListener('click', (event) => {
		const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
		if (!button || locked()) return;
		const index = items.findIndex((item) => item.id === Number(button.dataset.id));
		if (index === -1) return;
		const action = button.dataset.action!;
		if (action === 'remove') return remove(index);
		const item = items[index]!;
		items = moveItem(items, index, action === 'up' ? index - 1 : index + 1);
		render();
		focusButton(item.id, action);
	});

	// Drag and drop to reorder. Files dragged in from outside are left to onFiles().
	const rowOf = (event: Event) => (event.target as Element).closest<HTMLElement>('li[data-id]');
	const clearMarks = () => {
		for (const row of list.querySelectorAll<HTMLElement>('[data-drop]')) delete row.dataset.drop;
	};
	let dragged: number | null = null;

	list.addEventListener('dragstart', (event) => {
		const row = rowOf(event);
		if (!row || locked() || !event.dataTransfer) return event.preventDefault();
		dragged = Number(row.dataset.id);
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData(DRAG_TYPE, row.dataset.id!);
		row.dataset.dragging = '';
	});
	list.addEventListener('dragover', (event) => {
		const row = rowOf(event);
		if (dragged === null || !row || !event.dataTransfer?.types.includes(DRAG_TYPE)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'move';
		const box = row.getBoundingClientRect();
		const place = event.clientY < box.top + box.height / 2 ? 'before' : 'after';
		if (row.dataset.drop !== place) {
			clearMarks();
			row.dataset.drop = place;
		}
	});
	list.addEventListener('dragleave', (event) => {
		if (!list.contains(event.relatedTarget as Node | null)) clearMarks();
	});
	list.addEventListener('drop', (event) => {
		const row = rowOf(event);
		if (dragged === null || !row) return;
		event.preventDefault();
		const from = items.findIndex((item) => item.id === dragged);
		let to = items.findIndex((item) => item.id === Number(row.dataset.id));
		if (row.dataset.drop === 'after') to++;
		if (from < to) to--;
		clearMarks();
		if (from !== -1 && to !== -1 && from !== to) {
			items = moveItem(items, from, to);
			render();
		}
	});
	list.addEventListener('dragend', () => {
		dragged = null;
		clearMarks();
		for (const row of list.querySelectorAll<HTMLElement>('[data-dragging]')) delete row.dataset.dragging;
	});

	return {
		get items() {
			return items;
		},
		add(added) {
			items.push(...added);
			render();
		},
		clear() {
			for (const item of items) options.onRemove?.(item);
			items = [];
			render();
		},
	};
}
