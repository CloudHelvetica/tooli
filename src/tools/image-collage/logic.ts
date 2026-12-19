/** Collage layouts: where each image goes on the canvas. Pure: no DOM. */

export interface Size {
	width: number;
	height: number;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type Layout = 'row' | 'column' | 'grid';

export interface LayoutOptions {
	layout: Layout;
	/** Width of the whole collage in pixels (rows and grids) or of each image (columns). */
	width: number;
	/** Space between images and around the edge, in pixels. */
	gap: number;
	/** Grid only: number of columns. */
	columns: number;
	/** Grid only: cell width ÷ height, or 0 to use the images' average. */
	cellAspect: number;
}

export interface Placement {
	canvas: Size;
	/** Where each image is drawn, in input order. */
	cells: Rect[];
	/** Grid cells crop images to fill them; rows and columns show them whole. */
	crop: boolean;
}

const MAX_SIDE = 16384;

/** Lay out images; throws when there are none or the result would be too large to draw. */
export function layoutCollage(sizes: readonly Size[], options: LayoutOptions): Placement {
	if (!sizes.length) throw new Error('Add at least one image.');
	const gap = Math.max(0, Math.round(options.gap));
	let placement: Placement;
	if (options.layout === 'row') placement = rowLayout(sizes, options.width, gap);
	else if (options.layout === 'column') placement = columnLayout(sizes, options.width, gap);
	else placement = gridLayout(sizes, options, gap);
	const { width, height } = placement.canvas;
	if (width > MAX_SIDE || height > MAX_SIDE || width * height > 268_000_000) {
		throw new Error('The collage would be too large to draw. Choose a smaller width or fewer images.');
	}
	return placement;
}

/** Side by side at one height, scaled so the whole row is `width` wide. */
function rowLayout(sizes: readonly Size[], width: number, gap: number): Placement {
	const inner = Math.max(sizes.length, width - gap * (sizes.length + 1));
	// Widths at height 1, then the height that makes them add up to the inner width.
	const unit = sizes.map((s) => s.width / s.height);
	const height = Math.max(1, Math.round(inner / unit.reduce((a, b) => a + b, 0)));
	let x = gap;
	const cells = unit.map((u, i) => {
		const isLast = i === unit.length - 1;
		const w = isLast ? width - gap - x : Math.max(1, Math.round(u * height));
		const cell = { x, y: gap, width: w, height };
		x += w + gap;
		return cell;
	});
	return { canvas: { width, height: height + gap * 2 }, cells, crop: false };
}

/** Stacked at one width. */
function columnLayout(sizes: readonly Size[], width: number, gap: number): Placement {
	const inner = Math.max(1, width - gap * 2);
	let y = gap;
	const cells = sizes.map((s) => {
		const h = Math.max(1, Math.round((s.height / s.width) * inner));
		const cell = { x: gap, y, width: inner, height: h };
		y += h + gap;
		return cell;
	});
	return { canvas: { width, height: y }, cells, crop: false };
}

/** Equal cells, `columns` across, images cropped to fill them. */
function gridLayout(sizes: readonly Size[], options: LayoutOptions, gap: number): Placement {
	const columns = Math.max(1, Math.min(sizes.length, Math.round(options.columns)));
	const rows = Math.ceil(sizes.length / columns);
	const aspect = options.cellAspect > 0 ? options.cellAspect : averageAspect(sizes);
	const cellWidth = Math.max(1, Math.floor((options.width - gap * (columns + 1)) / columns));
	const cellHeight = Math.max(1, Math.round(cellWidth / aspect));
	const cells = sizes.map((_, i) => {
		const row = Math.floor(i / columns);
		const col = i % columns;
		// Centre a short last row.
		const inRow = row === rows - 1 ? sizes.length - row * columns : columns;
		const offset = ((columns - inRow) * (cellWidth + gap)) / 2;
		return {
			x: Math.round(gap + offset + col * (cellWidth + gap)),
			y: gap + row * (cellHeight + gap),
			width: cellWidth,
			height: cellHeight,
		};
	});
	return {
		canvas: { width: gap + columns * (cellWidth + gap), height: gap + rows * (cellHeight + gap) },
		cells,
		crop: true,
	};
}

function averageAspect(sizes: readonly Size[]): number {
	return sizes.reduce((sum, s) => sum + s.width / s.height, 0) / sizes.length;
}

/** The centred part of a `source` image that fills `target` without stretching. */
export function coverCrop(source: Size, target: Size): Rect {
	const scale = Math.max(target.width / source.width, target.height / source.height);
	const width = target.width / scale;
	const height = target.height / scale;
	return { x: (source.width - width) / 2, y: (source.height - height) / 2, width, height };
}

/** A sensible column count for `n` images: as square a grid as possible. */
export function defaultColumns(n: number): number {
	return Math.max(1, Math.ceil(Math.sqrt(n)));
}
