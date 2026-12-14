/// <reference types="astro/client" />

declare module 'virtual:tooli/linux-image' {
	/** Where the Linux sandbox's boot files are, or null if this build couldn't make them. */
	const image: import('./integrations/linux-image').LinuxImage | null;
	export default image;
}
