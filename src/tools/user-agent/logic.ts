/** A small User-Agent parser covering the browsers, systems and bots seen in practice. */

export interface ParsedUA {
	browser: { name: string; version: string } | null;
	engine: { name: string; version: string } | null;
	os: { name: string; version: string } | null;
	device: {
		type: 'desktop' | 'mobile' | 'tablet' | 'tv' | 'console' | 'bot' | 'unknown';
		vendor: string;
		model: string;
	};
	bot: string | null;
	notes: string[];
}

function match(ua: string, re: RegExp): string[] | null {
	const m = re.exec(ua);
	return m ? [...m] : null;
}

const BOTS: [RegExp, string][] = [
	[/Googlebot(?:-[A-Za-z]+)?\/?/, 'Googlebot'],
	[/bingbot/i, 'Bingbot'],
	[/DuckDuckBot/i, 'DuckDuckBot'],
	[/YandexBot/i, 'YandexBot'],
	[/Baiduspider/i, 'Baiduspider'],
	[/Applebot/i, 'Applebot'],
	[/GPTBot/i, 'GPTBot (OpenAI)'],
	[/ChatGPT-User/i, 'ChatGPT-User (OpenAI)'],
	[/ClaudeBot|Claude-User|Claude-SearchBot/i, 'ClaudeBot (Anthropic)'],
	[/PerplexityBot/i, 'PerplexityBot'],
	[/CCBot/i, 'CCBot (Common Crawl)'],
	[/facebookexternalhit|meta-externalagent/i, 'Facebook / Meta crawler'],
	[/Twitterbot/i, 'Twitterbot'],
	[/LinkedInBot/i, 'LinkedInBot'],
	[/Slackbot/i, 'Slackbot'],
	[/Discordbot/i, 'Discordbot'],
	[/WhatsApp/i, 'WhatsApp link preview'],
	[/TelegramBot/i, 'TelegramBot'],
	[/AhrefsBot/i, 'AhrefsBot'],
	[/SemrushBot/i, 'SemrushBot'],
	[/HeadlessChrome/, 'Headless Chrome'],
	[/^curl\//i, 'curl'],
	[/^Wget\//i, 'Wget'],
	[/python-requests|aiohttp|^Python-urllib|httpx/i, 'Python HTTP client'],
	[/^Go-http-client/i, 'Go HTTP client'],
	[/^axios|node-fetch|undici/i, 'Node.js HTTP client'],
	[/^okhttp/i, 'OkHttp'],
	[/^PostmanRuntime/i, 'Postman'],
	[/^insomnia/i, 'Insomnia'],
	[/bot\b|crawler|spider|crawl|slurp/i, 'Unknown bot'],
];

const WINDOWS: Record<string, string> = {
	'10.0': '10 or 11',
	'6.3': '8.1',
	'6.2': '8',
	'6.1': '7',
	'6.0': 'Vista',
	'5.2': 'XP x64',
	'5.1': 'XP',
};

export function parseUserAgent(input: string): ParsedUA {
	const ua = input.trim();
	if (!ua) throw new Error('Paste a User-Agent string.');
	const notes: string[] = [];

	let bot: string | null = null;
	for (const [re, name] of BOTS)
		if (re.test(ua)) {
			bot = name;
			break;
		}

	// Operating system
	let os: ParsedUA['os'] = null;
	let m: string[] | null;
	if ((m = match(ua, /Windows NT (\d+\.\d+)/))) {
		os = { name: 'Windows', version: WINDOWS[m[1]] ?? m[1] };
		if (m[1] === '10.0')
			notes.push(
				'Windows 11 still reports itself as Windows NT 10.0; only Client Hints can tell them apart.',
			);
	} else if ((m = match(ua, /(?:iPhone|CPU) OS (\d+(?:_\d+)*)/)))
		os = { name: 'iOS', version: m[1].replace(/_/g, '.') };
	else if ((m = match(ua, /iPad.*OS (\d+(?:_\d+)*)/)))
		os = { name: 'iPadOS', version: m[1].replace(/_/g, '.') };
	else if ((m = match(ua, /Android (\d+(?:\.\d+)*)/))) os = { name: 'Android', version: m[1] };
	else if (/Android/.test(ua)) os = { name: 'Android', version: '' };
	else if ((m = match(ua, /CrOS \S+ (\d+(?:\.\d+)*)/))) os = { name: 'ChromeOS', version: m[1] };
	else if ((m = match(ua, /Mac OS X (\d+(?:[._]\d+)*)/))) {
		os = { name: 'macOS', version: m[1].replace(/_/g, '.') };
		if (os.version.startsWith('10.15.7'))
			notes.push('Browsers freeze the macOS version at 10.15.7, so the real version may be newer.');
	} else if (/Macintosh/.test(ua)) os = { name: 'macOS', version: '' };
	else if (/PlayStation/.test(ua))
		os = { name: 'PlayStation', version: match(ua, /PlayStation \d+ ([\d.]+)/)?.[1] ?? '' };
	else if (/Xbox/.test(ua)) os = { name: 'Xbox', version: '' };
	else if (/Tizen/.test(ua)) os = { name: 'Tizen', version: match(ua, /Tizen ([\d.]+)/)?.[1] ?? '' };
	else if (/Web0S|webOS/.test(ua)) os = { name: 'webOS', version: '' };
	else if (/Ubuntu/.test(ua)) os = { name: 'Ubuntu', version: '' };
	else if (/Fedora/.test(ua)) os = { name: 'Fedora', version: '' };
	else if (/FreeBSD/.test(ua)) os = { name: 'FreeBSD', version: '' };
	else if (/Linux|X11/.test(ua)) os = { name: 'Linux', version: '' };

	// Engine
	let engine: ParsedUA['engine'] = null;
	if (/Gecko\/\d/.test(ua) && !/like Gecko/.test(ua) && (m = match(ua, /rv:([\d.]+)/)))
		engine = { name: 'Gecko', version: m[1] };
	else if ((m = match(ua, /rv:([\d.]+)\) like Gecko/)) && /Trident/.test(ua))
		engine = { name: 'Trident', version: m[1] };
	else if (/Trident\/([\d.]+)/.test(ua))
		engine = { name: 'Trident', version: match(ua, /Trident\/([\d.]+)/)![1] };
	else if ((m = match(ua, /Chrom(?:e|ium)\/([\d.]+)/))) engine = { name: 'Blink', version: m[1] };
	else if ((m = match(ua, /AppleWebKit\/([\d.]+)/))) engine = { name: 'WebKit', version: m[1] };
	else if ((m = match(ua, /Presto\/([\d.]+)/))) engine = { name: 'Presto', version: m[1] };
	if (engine && os && (os.name === 'iOS' || os.name === 'iPadOS') && engine.name !== 'WebKit') engine = null;
	if (!engine && /AppleWebKit\/([\d.]+)/.test(ua))
		engine = { name: 'WebKit', version: match(ua, /AppleWebKit\/([\d.]+)/)![1] };

	// Browser: most specific first, since many browsers also say "Chrome" and "Safari".
	const browsers: [RegExp, string][] = [
		[/EdgA?\/([\d.]+)/, 'Edge'],
		[/EdgiOS\/([\d.]+)/, 'Edge'],
		[/Edge\/([\d.]+)/, 'Edge (Legacy)'],
		[/OPR\/([\d.]+)/, 'Opera'],
		[/OPiOS\/([\d.]+)/, 'Opera'],
		[/Opera.*Version\/([\d.]+)/, 'Opera'],
		[/SamsungBrowser\/([\d.]+)/, 'Samsung Internet'],
		[/YaBrowser\/([\d.]+)/, 'Yandex Browser'],
		[/Vivaldi\/([\d.]+)/, 'Vivaldi'],
		[/UCBrowser\/([\d.]+)/, 'UC Browser'],
		[/DuckDuckGo\/([\d.]+)/, 'DuckDuckGo'],
		[/Brave\/([\d.]+)/, 'Brave'],
		[/FxiOS\/([\d.]+)/, 'Firefox'],
		[/CriOS\/([\d.]+)/, 'Chrome'],
		[/GSA\/([\d.]+)/, 'Google app'],
		[/FBAV\/([\d.]+)/, 'Facebook app'],
		[/Instagram ([\d.]+)/, 'Instagram app'],
		[/Electron\/([\d.]+)/, 'Electron'],
		[/Firefox\/([\d.]+)/, 'Firefox'],
		[/HeadlessChrome\/([\d.]+)/, 'Headless Chrome'],
		[/Chromium\/([\d.]+)/, 'Chromium'],
		[/Chrome\/([\d.]+)/, 'Chrome'],
		[/MSIE ([\d.]+)/, 'Internet Explorer'],
		[/Trident\/.*rv:([\d.]+)/, 'Internet Explorer'],
		[/Version\/([\d.]+).*Safari\//, 'Safari'],
		[/Version\/([\d.]+).*Mobile\//, 'Safari'],
	];
	let browser: ParsedUA['browser'] = null;
	for (const [re, name] of browsers)
		if ((m = match(ua, re))) {
			browser = { name, version: m[1] };
			break;
		}
	if (!browser && bot) {
		m = match(ua, /^[^/\s]+\/([\d.]+)/);
		browser = { name: bot, version: m?.[1] ?? '' };
	}
	if (browser && /; wv\)/.test(ua)) notes.push('This is an Android WebView: a web page shown inside an app.');
	if (browser?.name === 'Chrome' && /\.0\.0\.0/.test(browser.version))
		notes.push('Chrome reduces its version to the major number (x.0.0.0) for privacy.');

	// Device
	let type: ParsedUA['device']['type'] = 'unknown';
	let vendor = '';
	let model = '';
	if (bot) type = 'bot';
	else if (/iPad/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) || /Tablet/.test(ua))
		type = 'tablet';
	else if (/SmartTV|SMART-TV|Tizen|Web0S|BRAVIA|AppleTV|GoogleTV|Android TV|CrKey/i.test(ua)) type = 'tv';
	else if (/PlayStation|Xbox|Nintendo/.test(ua)) type = 'console';
	else if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/.test(ua)) type = 'mobile';
	else if (os) type = 'desktop';

	if (/iPhone/.test(ua)) [vendor, model] = ['Apple', 'iPhone'];
	else if (/iPad/.test(ua)) [vendor, model] = ['Apple', 'iPad'];
	else if (/Macintosh/.test(ua)) [vendor, model] = ['Apple', 'Mac'];
	else if ((m = match(ua, /Android[^;)]*;(?: [a-z]{2}[-_][a-zA-Z]{2};)? ([^;)]+?)(?: Build\/[^;)]+)?\)/))) {
		model = m[1].trim();
		if (model === 'K') {
			model = '';
			notes.push('Android hides the device model ("K") in reduced User-Agent strings.');
		}
		if (/^SM-|Galaxy/i.test(model)) vendor = 'Samsung';
		else if (/^Pixel/i.test(model)) vendor = 'Google';
		else if (/^(Redmi|Mi |M\d{4}|2\d{3})/i.test(model)) vendor = 'Xiaomi';
		else if (/^(CPH|OPPO)/i.test(model)) vendor = 'OPPO';
		else if (/OnePlus|^(GM|HD|KB|LE|NE)\d{4}/i.test(model)) vendor = 'OnePlus';
		else if (/moto/i.test(model)) vendor = 'Motorola';
		else if (/HUAWEI|^(ELE|VOG|ANA|NOH)-/i.test(model)) vendor = 'Huawei';
	}
	if (os?.name === 'iOS' || os?.name === 'iPadOS') {
		if (browser && browser.name !== 'Safari')
			notes.push(`On iOS every browser, ${browser.name} included, uses Safari's WebKit engine.`);
	}
	if (/Macintosh/.test(ua) && /Version\/[\d.]+.*Safari/.test(ua))
		notes.push('iPads ask for desktop sites by default and then look exactly like a Mac.');

	return { browser, engine, os, device: { type, vendor, model }, bot, notes };
}
