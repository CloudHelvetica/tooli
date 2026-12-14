/**
 * Before and after pictures of one page for Crop & Resize, drawn from a
 * single render of the original page. Browser only.
 */
import type { Size } from '~/lib/pdf-stamp';
import type { ResultView } from './logic';

export interface PreviewPictures {
	before: HTMLCanvasElement;
	after: HTMLCanvasElement;
}

function themeColor(name: string, fallback: string): string {
	return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Size a canvas for `css` CSS pixels at the screen's pixel ratio; returns its 2D context scaled to CSS pixels. */
function prepare(canvas: HTMLCanvasElement, css: Size): CanvasRenderingContext2D {
	const ratio = Math.min(window.devicePixelRatio || 1, 2);
	canvas.width = Math.max(1, Math.round(css.width * ratio));
	canvas.height = Math.max(1, Math.round(css.height * ratio));
	canvas.style.width = `${css.width}px`;
	canvas.style.aspectRatio = `${css.width} / ${css.height}`;
	const ctx = canvas.getContext('2d')!;
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	return ctx;
}

/**
 * Draw `page` (a render of the displayed page, `view` points in size) before
 * and after the change, at one scale so their sizes compare. `margin` is the
 * resize margin in points (0 for none).
 */
export function drawPreview(
	pictures: PreviewPictures,
	page: HTMLCanvasElement,
	view: Size,
	result: ResultView,
	margin: number,
	room: Size,
): void {
	const scale = Math.min(
		room.width / Math.max(view.width, result.sheet.width),
		room.height / Math.max(view.height, result.sheet.height),
	);
	const accent = themeColor('--accent', '#4f46e5');

	// Before: the page, with what will be cut away shaded.
	const before = prepare(pictures.before, { width: view.width * scale, height: view.height * scale });
	before.drawImage(page, 0, 0, view.width * scale, view.height * scale);
	const { source } = result;
	const sx = source.x * scale;
	const sy = (view.height - source.y - source.height) * scale;
	const sw = source.width * scale;
	const sh = source.height * scale;
	const cut = sw < view.width * scale - 0.5 || sh < view.height * scale - 0.5;
	if (cut) {
		before.save();
		before.fillStyle = 'rgba(15, 23, 42, 0.45)';
		before.beginPath();
		before.rect(0, 0, view.width * scale, view.height * scale);
		before.rect(sx, sy, sw, sh);
		before.fill('evenodd');
		before.setLineDash([5, 4]);
		before.strokeStyle = accent;
		before.lineWidth = 1.5;
		before.strokeRect(sx, sy, sw, sh);
		before.restore();
	}

	// After: the new sheet with the kept part placed on it.
	const { sheet, target } = result;
	const after = prepare(pictures.after, { width: sheet.width * scale, height: sheet.height * scale });
	after.fillStyle = '#ffffff';
	after.fillRect(0, 0, sheet.width * scale, sheet.height * scale);
	const ratio = page.width / view.width;
	after.drawImage(
		page,
		source.x * ratio,
		(view.height - source.y - source.height) * ratio,
		source.width * ratio,
		source.height * ratio,
		target.x * scale,
		(sheet.height - target.y - target.height) * scale,
		target.width * scale,
		target.height * scale,
	);
	if (margin > 0) {
		after.save();
		after.setLineDash([4, 4]);
		after.strokeStyle = accent;
		after.globalAlpha = 0.6;
		after.lineWidth = 1;
		after.strokeRect(
			margin * scale,
			margin * scale,
			(sheet.width - 2 * margin) * scale,
			(sheet.height - 2 * margin) * scale,
		);
		after.restore();
	}
}
