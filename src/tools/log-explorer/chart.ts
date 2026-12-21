/** The timeline: stacked columns of errors, warnings and the rest, with a tooltip and drag to zoom. */
import { h } from '~/lib/dom';
import type { Bucket } from './engine';

const NS = 'http://www.w3.org/2000/svg';
const HEIGHT = 150;
const AXIS = 20;
const LEFT = 44;
const GAP = 2;

/** Bottom to top. The colours are set in Tool.astro, for light and dark mode. */
export const SERIES = [
	{ key: 'other', label: 'Other entries', color: 'var(--log-other)' },
	{ key: 'warning', label: 'Warnings', color: 'var(--log-warning)' },
	{ key: 'error', label: 'Errors', color: 'var(--log-error)' },
] as const;

function svg<K extends keyof SVGElementTagNameMap>(
	tag: K,
	attributes: Record<string, string | number>,
	text?: string,
): SVGElementTagNameMap[K] {
	const el = document.createElementNS(NS, tag);
	for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
	if (text !== undefined) el.textContent = text;
	return el;
}

/** A round number at or above `value`: 1, 2, 4, 5 or 10 times a power of ten. */
export function niceMax(value: number): number {
	const power = 10 ** Math.floor(Math.log10(Math.max(1, value)));
	return [1, 2, 4, 5, 10].map((m) => m * power).find((n) => n >= value) ?? value;
}

export interface ChartOptions {
	buckets: Bucket[];
	/** Milliseconds each bucket covers. */
	step: number;
	formatTime: (time: number) => string;
	/** Short form for the axis. */
	formatTick: (time: number) => string;
	/** Buckets were chosen by dragging or clicking. */
	onSelect: (first: number, last: number) => void;
}

export function drawTimeline(container: HTMLElement, options: ChartOptions): void {
	const { buckets, step, formatTime, formatTick, onSelect } = options;
	const width = Math.max(280, container.clientWidth);
	const plot = width - LEFT;
	const slot = plot / buckets.length;
	const bar = Math.min(24, Math.max(1, slot - (slot > 4 ? GAP : 0)));
	const total = (b: Bucket) => b.error + b.warning + b.other;
	const max = niceMax(Math.max(...buckets.map(total)));
	const top = 6;
	const y = (value: number) => top + (HEIGHT - top) * (1 - value / max);
	const x = (i: number) => LEFT + i * slot;

	const chart = svg('svg', {
		width,
		height: HEIGHT + AXIS,
		viewBox: `0 0 ${width} ${HEIGHT + AXIS}`,
		class: 'block touch-pan-y select-none cursor-crosshair',
		role: 'img',
		'aria-label': 'Entries over time. The same numbers are in the table below.',
	});
	for (const value of max > 1 ? [0, max / 2, max] : [0, max]) {
		if (!Number.isInteger(value)) continue;
		chart.append(
			svg('line', { x1: LEFT, x2: width, y1: y(value), y2: y(value), stroke: 'var(--line)' }),
			svg(
				'text',
				{ x: LEFT - 8, y: y(value) + 4, 'text-anchor': 'end', fill: 'var(--muted)', 'font-size': 11 },
				new Intl.NumberFormat(undefined, value >= 10_000 ? { notation: 'compact' } : {}).format(value),
			),
		);
	}

	const highlight = svg('rect', { y: 0, height: HEIGHT, fill: 'var(--accent)', opacity: 0, x: 0, width: 0 });
	chart.append(highlight);
	buckets.forEach((bucket, i) => {
		let base = 0;
		for (const { key, color } of SERIES) {
			const value = bucket[key];
			if (!value) continue;
			const from = y(base);
			base += value;
			// The gap between stacked parts comes off the upper one, but never all of it.
			const height = Math.max(1.5, from - y(base) - (base > value ? GAP : 0));
			const isTop = base === total(bucket);
			const left = x(i) + (slot - bar) / 2;
			const r = isTop ? Math.min(4, bar / 2, height) : 0;
			const up = y(base);
			chart.append(
				svg('path', {
					d: `M${left},${up + height}V${up + r}Q${left},${up} ${left + r},${up}H${left + bar - r}Q${left + bar},${up} ${left + bar},${up + r}V${up + height}Z`,
					fill: color,
				}),
			);
		}
	});

	// Time labels, as many as fit.
	const every = Math.max(1, Math.ceil(96 / slot));
	for (let i = 0; i < buckets.length; i += every) {
		if (x(i) + 80 > width && i > 0) break;
		chart.append(
			svg(
				'text',
				{ x: x(i), y: HEIGHT + 15, fill: 'var(--muted)', 'font-size': 11 },
				formatTick(buckets[i]!.start),
			),
		);
	}

	const tooltip = h(
		'div',
		'pointer-events-none absolute top-0 z-10 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg',
	);
	tooltip.hidden = true;

	const bucketAt = (event: PointerEvent) => {
		const at = event.clientX - chart.getBoundingClientRect().left - LEFT;
		return Math.min(buckets.length - 1, Math.max(0, Math.floor(at / slot)));
	};
	let dragFrom: number | null = null;
	const mark = (first: number, last: number, opacity: number) => {
		highlight.setAttribute('x', String(x(first)));
		highlight.setAttribute('width', String((last - first + 1) * slot));
		highlight.setAttribute('opacity', String(opacity));
	};
	const show = (event: PointerEvent) => {
		const i = bucketAt(event);
		const [first, last] = dragFrom === null ? [i, i] : [Math.min(i, dragFrom), Math.max(i, dragFrom)];
		mark(first, last, dragFrom === null ? 0.1 : 0.2);
		const covered = buckets.slice(first, last + 1);
		tooltip.replaceChildren(
			h(
				'p',
				'mb-1 font-medium whitespace-nowrap',
				`${formatTime(buckets[first]!.start)} – ${formatTime(buckets[last]!.start + step)}`,
			),
			...SERIES.toReversed().map(({ key, label, color }) =>
				h(
					'p',
					'flex items-center gap-2',
					h('span', { class: 'size-2 rounded-sm', style: `background:${color}` }),
					h('span', 'text-muted', label),
					h(
						'span',
						'ml-auto pl-4 font-medium tabular-nums',
						covered.reduce((sum, b) => sum + b[key], 0).toLocaleString(),
					),
				),
			),
		);
		tooltip.hidden = false;
		const middle = x(first) + ((last - first + 1) * slot) / 2;
		const left = middle < width / 2 ? x(last + 1) + 8 : x(first) - tooltip.offsetWidth - 8;
		tooltip.style.left = `${Math.max(0, Math.min(width - tooltip.offsetWidth, left))}px`;
	};
	const hide = () => {
		tooltip.hidden = true;
		if (dragFrom === null) highlight.setAttribute('opacity', '0');
	};
	chart.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		dragFrom = bucketAt(event);
		chart.setPointerCapture(event.pointerId);
		show(event);
	});
	chart.addEventListener('pointermove', show);
	chart.addEventListener('pointerleave', hide);
	chart.addEventListener('pointercancel', () => {
		dragFrom = null;
		hide();
	});
	chart.addEventListener('pointerup', (event) => {
		if (dragFrom === null) return;
		const to = bucketAt(event);
		const from = dragFrom;
		dragFrom = null;
		hide();
		onSelect(Math.min(from, to), Math.max(from, to));
	});
	container.replaceChildren(chart, tooltip);
}

/** A group's own small timeline: one bar per slice of the period. */
export function sparkline(values: number[]): SVGSVGElement {
	const max = Math.max(1, ...values);
	const chart = svg('svg', { width: 96, height: 20, viewBox: '0 0 96 20', 'aria-hidden': 'true' });
	chart.append(svg('line', { x1: 0, x2: 96, y1: 19.5, y2: 19.5, stroke: 'var(--line)' }));
	const slot = 96 / values.length;
	values.forEach((value, i) => {
		if (!value) return;
		const height = Math.max(2, (value / max) * 19);
		chart.append(svg('rect', { x: i * slot, y: 20 - height, width: slot - 1, height, fill: 'var(--muted)' }));
	});
	return chart;
}
