/** What a scanned code holds, worked out from its text. Pure: no DOM. */

export type CodeKind = 'url' | 'wifi' | 'contact' | 'email' | 'phone' | 'sms' | 'location' | 'otp' | 'text';

export interface CodeField {
	label: string;
	value: string;
}

export interface DescribedCode {
	kind: CodeKind;
	/** A short name for the kind, e.g. "Wi-Fi network". */
	title: string;
	fields: CodeField[];
	/** A link that acts on the code (open the site, write the email…), when there is one. */
	href?: string;
	/** Things worth knowing before acting on it. */
	warnings: string[];
}

const KIND_TITLES: Record<CodeKind, string> = {
	url: 'Link',
	wifi: 'Wi-Fi network',
	contact: 'Contact',
	email: 'Email',
	phone: 'Phone number',
	sms: 'Text message',
	location: 'Location',
	otp: '2FA setup code',
	text: 'Text',
};

/**
 * Split `KEY:value;KEY:value;` as used by Wi-Fi and MECARD codes, where `\` escapes `;`, `,`, `:`
 * and `\`.
 */
export function parseSemicolonFields(body: string): Map<string, string> {
	const fields = new Map<string, string>();
	let key = '';
	let value = '';
	let inValue = false;
	for (let i = 0; i < body.length; i++) {
		const ch = body[i];
		if (ch === '\\' && i + 1 < body.length) {
			const next = body[++i];
			if (inValue) value += next;
			else key += next;
		} else if (!inValue && ch === ':') {
			inValue = true;
		} else if (inValue && ch === ';') {
			if (key) fields.set(key.trim().toUpperCase(), value);
			key = value = '';
			inValue = false;
		} else if (inValue) {
			value += ch;
		} else {
			key += ch;
		}
	}
	if (inValue && key) fields.set(key.trim().toUpperCase(), value);
	return fields;
}

function urlWarnings(url: URL): string[] {
	const warnings: string[] = [];
	if (url.protocol === 'http:') warnings.push('The link isn’t encrypted (http, not https).');
	if (url.hostname.startsWith('xn--') || url.hostname.includes('.xn--')) {
		warnings.push('The address uses look-alike international characters. Check it is the site you expect.');
	}
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname)) {
		warnings.push('The link goes to a bare IP address rather than a named site.');
	}
	if (url.username || url.password) {
		warnings.push(
			'The link contains a user name before the address, a trick to make it look like another site.',
		);
	}
	const shorteners = [
		'bit.ly',
		'tinyurl.com',
		't.co',
		'goo.gl',
		'ow.ly',
		'is.gd',
		'buff.ly',
		'rebrand.ly',
		'cutt.ly',
	];
	if (shorteners.includes(url.hostname.replace(/^www\./, ''))) {
		warnings.push('This is a shortened link: you can’t see where it leads until you open it.');
	}
	return warnings;
}

function vcardFields(text: string): CodeField[] {
	// Unfold continuation lines, then read the properties people care about.
	const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
	const labels: Record<string, string> = {
		FN: 'Name',
		ORG: 'Organisation',
		TITLE: 'Job title',
		TEL: 'Phone',
		EMAIL: 'Email',
		URL: 'Website',
		ADR: 'Address',
		NOTE: 'Note',
	};
	const fields: CodeField[] = [];
	let name = '';
	for (const line of lines) {
		const colon = line.indexOf(':');
		if (colon < 0) continue;
		const property = line.slice(0, colon).split(';')[0].toUpperCase();
		const value = line
			.slice(colon + 1)
			.replace(/\\n/gi, ', ')
			.replace(/\\([,;\\])/g, '$1');
		if (property === 'N' && !name) name = value.split(';').filter(Boolean).reverse().join(' ');
		const label = labels[property];
		if (label && value.replace(/[;,\s]/g, '')) {
			fields.push({ label, value: property === 'ADR' ? value.split(';').filter(Boolean).join(', ') : value });
		}
	}
	if (name && !fields.some((f) => f.label === 'Name')) fields.unshift({ label: 'Name', value: name });
	return fields;
}

function mecardFields(body: string): CodeField[] {
	const map = parseSemicolonFields(body);
	const fields: CodeField[] = [];
	const name = map.get('N');
	if (name) fields.push({ label: 'Name', value: name.split(',').reverse().join(' ').trim() });
	for (const [key, label] of [
		['TEL', 'Phone'],
		['EMAIL', 'Email'],
		['URL', 'Website'],
		['ADR', 'Address'],
		['NOTE', 'Note'],
	] as const) {
		const value = map.get(key);
		if (value) fields.push({ label, value });
	}
	return fields;
}

function make(kind: CodeKind, fields: CodeField[], extra: Partial<DescribedCode> = {}): DescribedCode {
	return { kind, title: KIND_TITLES[kind], fields, warnings: [], ...extra };
}

/** Work out what a code's text is: a link, Wi-Fi login, contact, and so on. */
export function describeCode(raw: string): DescribedCode {
	const text = raw.trim();
	const lower = text.toLowerCase();

	if (lower.startsWith('wifi:')) {
		const map = parseSemicolonFields(text.slice(5));
		const security = (map.get('T') ?? '').toUpperCase();
		const fields: CodeField[] = [{ label: 'Network', value: map.get('S') ?? '' }];
		if (map.get('P')) fields.push({ label: 'Password', value: map.get('P')! });
		fields.push({
			label: 'Security',
			value: security === 'NOPASS' || !security ? 'None (open network)' : security,
		});
		if (map.get('H')?.toLowerCase() === 'true') fields.push({ label: 'Hidden', value: 'Yes' });
		return make('wifi', fields);
	}

	if (/^begin:vcard/i.test(text)) return make('contact', vcardFields(text));
	if (lower.startsWith('mecard:')) return make('contact', mecardFields(text.slice(7)));

	if (lower.startsWith('otpauth://')) {
		const url = safeUrl(text);
		const label = decodeURIComponent(url?.pathname.replace(/^\/+/, '') ?? '');
		const fields: CodeField[] = [{ label: 'Account', value: label }];
		const issuer = url?.searchParams.get('issuer');
		if (issuer) fields.push({ label: 'Issuer', value: issuer });
		return make('otp', fields, {
			warnings: ['This holds a 2FA secret. Only add it to an authenticator app you trust.'],
		});
	}

	if (lower.startsWith('mailto:')) {
		const url = safeUrl(text);
		const fields: CodeField[] = [{ label: 'To', value: decodeURIComponent(url?.pathname ?? text.slice(7)) }];
		const subject = url?.searchParams.get('subject');
		const body = url?.searchParams.get('body');
		if (subject) fields.push({ label: 'Subject', value: subject });
		if (body) fields.push({ label: 'Message', value: body });
		return make('email', fields, { href: text });
	}
	const matmsg = /^matmsg:/i.test(text) ? parseSemicolonFields(text.slice(7)) : null;
	if (matmsg) {
		const fields: CodeField[] = [{ label: 'To', value: matmsg.get('TO') ?? '' }];
		if (matmsg.get('SUB')) fields.push({ label: 'Subject', value: matmsg.get('SUB')! });
		if (matmsg.get('BODY')) fields.push({ label: 'Message', value: matmsg.get('BODY')! });
		return make('email', fields);
	}

	if (lower.startsWith('tel:'))
		return make('phone', [{ label: 'Number', value: text.slice(4) }], { href: text });

	const sms = /^sms(?:to)?:([^:?]*)(?:[:?](?:body=)?(.*))?$/i.exec(text);
	if (sms) {
		const fields: CodeField[] = [{ label: 'To', value: sms[1] }];
		if (sms[2]) fields.push({ label: 'Message', value: decodeURIComponent(sms[2]) });
		return make('sms', fields, { href: `sms:${sms[1]}` });
	}

	const geo = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(text);
	if (geo) {
		return make('location', [
			{ label: 'Latitude', value: geo[1] },
			{ label: 'Longitude', value: geo[2] },
		]);
	}

	if (/^https?:\/\//i.test(text) && !/\s/.test(text)) {
		const url = safeUrl(text);
		if (url) {
			return make('url', [{ label: 'Site', value: url.hostname }], {
				href: url.href,
				warnings: urlWarnings(url),
			});
		}
	}

	return make('text', []);
}

function safeUrl(text: string): URL | null {
	try {
		return new URL(text);
	} catch {
		return null;
	}
}

/** Barcode formats, as the Barcode Detection API names them, in plain words. */
export function formatName(format: string): string {
	const names: Record<string, string> = {
		qr_code: 'QR code',
		aztec: 'Aztec',
		code_128: 'Code 128',
		code_39: 'Code 39',
		code_93: 'Code 93',
		codabar: 'Codabar',
		data_matrix: 'Data Matrix',
		ean_13: 'EAN-13',
		ean_8: 'EAN-8',
		itf: 'ITF',
		pdf417: 'PDF417',
		upc_a: 'UPC-A',
		upc_e: 'UPC-E',
	};
	return names[format] ?? format;
}
