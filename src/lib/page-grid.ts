/**
 * A grid of page thumbnails for the PDF tools, built from a `<template>` in
 * the tool's markup. The template's root element is cloned once per page and
 * must contain `[data-img]` (an <img>), `[data-label]` and `[data-badge]`.
 * Previews render lazily as pages scroll into view.
 */
import { PagePreviews, type PageSize, type PDFDocumentProxy } from './pdf-render';

export interface PageCell {
	/** The cloned root element (usually a <button>). */
	el: HTMLElement;
	img: HTMLImageElement;
	label: HTMLElement;
	badge: HTMLElement;
	/** 0-based page index. */
	index: number;
}

export interface PageGridOptions {
	/** Called when a page is clicked, with the click (for Shift / Alt). */
	onClick?: (index: number, event: MouseEvent) => void;
	/** Longest side of a preview in CSS pixels. Default 120. */
	previewSize?: number;
}

/** Give an <img> its page's proportions before the preview exists, so the grid doesn't jump. */
export function sizeImage(img: HTMLImageElement, size: Pick<PageSize, 'width' | 'height'>): void {
	img.style.aspectRatio = `${size.width} / ${size.height}`;
	img.classList.add(size.width >= size.height ? 'w-full' : 'h-full');
}

export class PageGrid {
	readonly cells: PageCell[] = [];
	private readonly previews: PagePreviews;

	constructor(
		private readonly grid: HTMLElement,
		template: HTMLTemplateElement,
		doc: PDFDocumentProxy,
		sizes: PageSize[],
		options: PageGridOptions = {},
	) {
		this.previews = new PagePreviews(doc, { size: options.previewSize ?? 120 });
		const fragment = document.createDocumentFragment();
		sizes.forEach((size, index) => {
			const el = (template.content.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement;
			const img = el.querySelector<HTMLImageElement>('[data-img]')!;
			const label = el.querySelector<HTMLElement>('[data-label]')!;
			const badge = el.querySelector<HTMLElement>('[data-badge]')!;
			label.textContent = String(index + 1);
			img.alt = `Page ${index + 1}`;
			sizeImage(img, size);
			if (options.onClick) el.addEventListener('click', (event) => options.onClick!(index, event));
			this.cells.push({ el, img, label, badge, index });
			fragment.append(el);
		});
		grid.replaceChildren(fragment);
		grid.hidden = false;
		for (const cell of this.cells) this.previews.observe(cell.img, cell.index);
	}

	/** Remove the grid's pages and free their previews. */
	destroy(): void {
		this.previews.destroy();
		this.grid.replaceChildren();
		this.grid.hidden = true;
	}
}
