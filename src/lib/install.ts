/**
 * Installing Tooli as an app. Chrome, Edge and Android offer it through `beforeinstallprompt`,
 * which fires once per page; this module keeps the event so any button on the page can use it.
 * Safari and Firefox install from their own menus, so `installHelp` says where.
 */
interface InstallPrompt extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

window.addEventListener('beforeinstallprompt', (event) => {
	event.preventDefault();
	deferred = event as InstallPrompt;
	notify();
});
window.addEventListener('appinstalled', () => {
	deferred = null;
	notify();
});

/** Calls `listener` whenever installing becomes possible or the app is installed. */
export function onInstallChange(listener: () => void): void {
	listeners.add(listener);
}

/** True when the browser's own install prompt can be shown from a button. */
export function canPrompt(): boolean {
	return deferred !== null;
}

/** True when this page is running as the installed app. */
export function isInstalled(): boolean {
	return (
		matchMedia('(display-mode: standalone)').matches ||
		matchMedia('(display-mode: window-controls-overlay)').matches ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true
	);
}

/** Shows the browser's install prompt. Resolves to true if the user installed the app. */
export async function promptInstall(): Promise<boolean> {
	const prompt = deferred;
	if (!prompt) return false;
	deferred = null;
	await prompt.prompt();
	const { outcome } = await prompt.userChoice;
	notify();
	return outcome === 'accepted';
}

/** Where to find "install" in browsers that don't offer a prompt to the page. */
export function installHelp(userAgent = navigator.userAgent): string {
	const ios =
		/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
	if (ios) return 'Tap the Share button, then Add to Home Screen.';
	if (/Firefox\//.test(userAgent)) {
		return /Android/.test(userAgent)
			? 'Open the menu (⋮), then Add to Home screen.'
			: 'Firefox on computers can’t install web apps. Open Tooli in Chrome, Edge or Safari to install it. Offline use still works here.';
	}
	if (/Safari\//.test(userAgent) && !/Chrome|Chromium|Edg\//.test(userAgent)) {
		return 'In the menu bar, choose File, then Add to Dock.';
	}
	return 'Use the install icon at the right of the address bar, or Install Tooli in the browser’s menu. If nothing is offered, Tooli is probably installed already: look for it in your apps.';
}
