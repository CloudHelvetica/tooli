/// <reference types="astro/client" />

declare module 'virtual:tooli/linux-image' {
	/** Where the Linux sandbox's boot files are, or null if this build couldn't make them. */
	const image: import('./integrations/linux-image').LinuxImage | null;
	export default image;
}

declare module 'virtual:tooli/linux-packages' {
	/** Alpine packages for the Linux sandbox's apk, or null if this build couldn't fetch them. */
	const packages: import('./integrations/linux-packages').LinuxPackages | null;
	export default packages;
}

declare module 'virtual:tooli/distros' {
	/** Systems the Linux sandbox boots with one click (those this build could download). */
	const distros: import('./integrations/distros').Distro[];
	export default distros;
}

declare module 'turndown-plugin-gfm' {
	/** Tables, strikethrough and task lists for Turndown. */
	export const gfm: import('turndown').Plugin;
}

declare module 'imagetracerjs' {
	interface TraceImageData {
		width: number;
		height: number;
		data: Uint8ClampedArray;
	}
	/** Options are documented at https://github.com/jankovicsandras/imagetracerjs/blob/master/options.md */
	const ImageTracer: {
		imagedataToSVG(image: TraceImageData, options?: Record<string, unknown>): string;
	};
	export default ImageTracer;
}
