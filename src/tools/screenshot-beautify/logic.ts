/** Layout and backgrounds for framing a screenshot. Pure. */

export const BACKGROUNDS: Record<string, { label: string; stops: string[]; angle: number }> = {
	sunset: { label: 'Sunset', stops: ['#ff9a8b', '#ff6a88', '#ff99ac'], angle: 135 },
	ocean: { label: 'Ocean', stops: ['#2193b0', '#6dd5ed'], angle: 135 },
	violet: { label: 'Violet', stops: ['#7f7fd5', '#86a8e7', '#91eae4'], angle: 135 },
	peach: { label: 'Peach', stops: ['#ffecd2', '#fcb69f'], angle: 135 },
	mint: { label: 'Mint', stops: ['#d4fc79', '#96e6a1'], angle: 135 },
	night: { label: 'Night', stops: ['#0f2027', '#203a43', '#2c5364'], angle: 135 },
	candy: { label: 'Candy', stops: ['#a18cd1', '#fbc2eb'], angle: 135 },
	slate: { label: 'Slate', stops: ['#e2e8f0', '#cbd5e1'], angle: 180 },
	white: { label: 'White', stops: ['#ffffff'], angle: 0 },
	black: { label: 'Black', stops: ['#111111'], angle: 0 },
	none: { label: 'Transparent', stops: [], angle: 0 },
};

export type Frame = 'none' | 'mac' | 'mac-dark' | 'browser';
export const FRAME_BAR = 44; // title bar height in screenshot pixels at scale 1

export interface LayoutOptions {
	/** Padding as a fraction of the screenshot's longer side. */
	padding: number;
	/** Output aspect ratio (width / height), or 0 to fit the screenshot. */
	aspect: number;
	frame: Frame;
}

export interface Layout {
	width: number;
	height: number;
	/** Where the framed screenshot (frame bar included) goes. */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Height of the frame bar in output pixels. */
	bar: number;
}

/** Canvas size and position of the screenshot, at the screenshot's own resolution. */
export function layout(imageWidth: number, imageHeight: number, o: LayoutOptions): Layout {
	const bar = o.frame === 'none' ? 0 : Math.round(FRAME_BAR * Math.max(1, imageWidth / 1200));
	const w = imageWidth;
	const h = imageHeight + bar;
	const pad = Math.round(Math.max(w, h) * o.padding);
	let width = w + pad * 2;
	let height = h + pad * 2;
	if (o.aspect > 0) {
		if (width / height < o.aspect) width = Math.round(height * o.aspect);
		else height = Math.round(width / o.aspect);
	}
	return { width, height, x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), w, h, bar };
}

/** Start and end points of a CSS-style linear gradient at `angle` degrees across a box. */
export function gradientLine(width: number, height: number, angle: number): [number, number, number, number] {
	const rad = ((angle - 90) * Math.PI) / 180;
	const dx = Math.cos(rad);
	const dy = Math.sin(rad);
	const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
	const cx = width / 2;
	const cy = height / 2;
	return [cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half];
}

export const ASPECTS: { value: string; label: string }[] = [
	{ value: '0', label: 'Fit the screenshot' },
	{ value: '1.7778', label: '16:9 (slides, YouTube)' },
	{ value: '1', label: '1:1 (square)' },
	{ value: '1.3333', label: '4:3' },
	{ value: '0.8', label: '4:5 (Instagram)' },
	{ value: '1.91', label: '1.91:1 (link previews)' },
];
