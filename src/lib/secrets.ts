/**
 * Finds secrets (API keys, passwords, private keys…) and personal data (emails, phone numbers…)
 * in text. Shared by the Prompt Redactor and the Secret Scanner so both stay in step. Pure: no DOM.
 */

export type SecretKind =
	| 'private-key'
	| 'jwt'
	| 'credentials'
	| 'api-key'
	| 'password'
	| 'token'
	| 'entropy'
	| 'card'
	| 'iban'
	| 'email'
	| 'phone'
	| 'ip'
	| 'custom';

/** Kinds that are secrets in their own right, as opposed to personal data. */
export const SECRET_KINDS: SecretKind[] = [
	'private-key',
	'jwt',
	'credentials',
	'api-key',
	'password',
	'token',
];
export const PERSONAL_KINDS: SecretKind[] = ['email', 'phone', 'ip'];
export const FINANCIAL_KINDS: SecretKind[] = ['card', 'iban'];

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];

interface MatchContext {
	text: string;
	match: RegExpExecArray;
	/** Index of the capture group holding the value, or 0 for the whole match. */
	group: number;
}

export interface Rule {
	id: string;
	kind: SecretKind;
	severity: Severity;
	/** Shown to the user. A function can name the variable, e.g. "Secret in DB_PASSWORD". */
	label: string | ((ctx: MatchContext) => string);
	/** Placeholder prefix for the redactor, e.g. "API_KEY" → `[API_KEY_1]`. */
	placeholder: string | ((ctx: MatchContext) => string);
	/** Must have the `g` and `d` flags. */
	pattern: RegExp;
	/** Capture groups that hold the secret; the first one that matched is used. Default: the whole match. */
	groups?: number[];
	/** Precise rules (known key formats) win over generic ones when they overlap. */
	precise?: boolean;
	validate?: (value: string, ctx: MatchContext) => boolean;
}

export interface Finding {
	ruleId: string;
	kind: SecretKind;
	severity: Severity;
	label: string;
	placeholder: string;
	/** The secret itself: what gets masked or replaced. */
	value: string;
	start: number;
	end: number;
	/** The whole match (e.g. `password = "…"`); no other finding may overlap it. */
	spanStart: number;
	spanEnd: number;
	/** Set when this is another occurrence of a value an earlier rule found. */
	repeat?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Validators

/** Shannon entropy in bits per character. */
export function entropy(text: string): number {
	if (!text) return 0;
	const counts = new Map<string, number>();
	for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
	let bits = 0;
	const n = text.length;
	for (const count of counts.values()) {
		const p = count / n;
		bits -= p * Math.log2(p);
	}
	return bits;
}

const hasUpper = (s: string) => /[A-Z]/.test(s);
const hasLower = (s: string) => /[a-z]/.test(s);
const hasDigit = (s: string) => /\d/.test(s);

/** Mixed case and digits: what random keys look like, unlike words and identifiers. */
function looksRandom(value: string): boolean {
	return hasUpper(value) && hasLower(value) && hasDigit(value);
}

export function luhn(digits: string): boolean {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let d = digits.charCodeAt(i) - 48;
		if (d < 0 || d > 9) return false;
		if (double) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		double = !double;
	}
	return sum % 10 === 0;
}

function isCardNumber(raw: string): boolean {
	const separators = new Set(raw.replace(/\d/g, ''));
	if (separators.size > 1) return false;
	const digits = raw.replace(/\D/g, '');
	if (digits.length < 13 || digits.length > 19) return false;
	if (/^(\d)\1+$/.test(digits)) return false;
	if (!/^(?:4|5[1-5]|2[2-7]|3[047-9]|6)/.test(digits)) return false;
	return luhn(digits);
}

const IBAN_LENGTHS: Record<string, number> = Object.fromEntries(
	(
		'AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 ' +
		'DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 IL23 IQ23 ' +
		'IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 ' +
		'MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 ' +
		'SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30'
	)
		.split(' ')
		.map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);

export function isIban(raw: string): boolean {
	const iban = raw.replace(/ /g, '').toUpperCase();
	if (IBAN_LENGTHS[iban.slice(0, 2)] !== iban.length) return false;
	const rearranged = iban.slice(4) + iban.slice(0, 4);
	let remainder = 0;
	for (const ch of rearranged) {
		const code = ch.charCodeAt(0);
		const value = code >= 65 ? String(code - 55) : ch;
		for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
	}
	return remainder === 1;
}

function isPhone(raw: string): boolean {
	const digits = raw.replace(/\D/g, '');
	if (digits.length < 7 || digits.length > 15) return false;
	if (raw.startsWith('+')) return digits.length >= 8;
	if (raw.includes('(')) return digits.length >= 10;
	// Without a country code, only accept common national layouts so dates, versions and
	// numeric IDs don't count: 555-123-4567, 555.123.4567, 020 7946 0958, 06-12345678.
	return (
		/^\d{3}([-. ])\d{3}\1\d{4}$/.test(raw) ||
		/^0\d{1,4}[- ]\d{3,4}[- ]?\d{3,4}$/.test(raw) ||
		/^0\d{1,3}-\d{6,8}$/.test(raw)
	);
}

function isIpv4(raw: string): boolean {
	const parts = raw.split('.').map(Number);
	if (parts.length !== 4 || parts.some((p) => p > 255)) return false;
	// Loopback, "any" and broadcast addresses reveal nothing.
	return parts[0] !== 127 && raw !== '0.0.0.0' && raw !== '255.255.255.255';
}

export function isIpv6(raw: string): boolean {
	let address = raw;
	// An embedded IPv4 tail (::ffff:192.0.2.1) counts as two groups.
	const v4 = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
	let extra = 0;
	if (v4) {
		if (v4[1]!.split('.').some((p) => Number(p) > 255)) return false;
		address = address.slice(0, address.length - v4[1]!.length) + (address.endsWith(`:${v4[1]}`) ? '0' : '');
		extra = 1;
	}
	const halves = address.split('::');
	if (halves.length > 2) return false;
	const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')));
	if (groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
	const count = groups.length + extra;
	if (halves.length === 1) return count === 8;
	if (count > 7 || groups.length < 2) return false;
	// "::1" and "::" are loopback / unspecified.
	return !/^(?:0*:)*:?0*1?$/.test(raw);
}

/** Values that are clearly placeholders or references, not secrets. */
export function isPlaceholder(value: string): boolean {
	const v = value.trim();
	if (v.length < 3) return true;
	return (
		/^\$\{[^}]*\}?$|^\$[A-Za-z_][A-Za-z0-9_]*$|^\$\([^)]*\)?$|^\{\{.*\}\}$|^%\(.*\)s$|^%[A-Z_]+%$|^<[^>]*>$|^\[[^\]]*\]$/.test(
			v,
		) ||
		/^(?:x+|\*+|•+|\.+|-+|_+|#+|0+|1234\d*|abc\d*)$/i.test(v) ||
		/^(?:change[_-]?me|change[_-]?this|password\d*|passwd|pass|secret|token|key|api[_-]?key|example|sample|dummy|demo|test(?:ing)?|todo|tbd|none|null|nil|undefined|true|false|yes|no|on|off|empty|redacted|removed|hidden|masked|required|optional|string|str|bearer|basic|default|env|value|foo|bar|baz|qwerty|letmein|admin)$/i.test(
			v,
		) ||
		/^(?:your|my|some|enter|insert|replace|put)[_\- ]|[_\- ](?:here|goes[_\- ]here)$|^xxx|xxx$/i.test(v) ||
		/^(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|env\(|ENV\[|getenv|secrets\.|vault:|ref\+|arn:aws:secretsmanager|op:\/\/|sm:\/\/)/.test(
			v,
		)
	);
}

/** Lines that hold hashes and checksums (lockfiles, SRI), which look random but aren't secret. */
const CHECKSUM_LINE =
	/integrity|checksum|sha(?:1|256|384|512)?\b|\bhash\b|digest|"resolved"|\betag\b|commit/i;

function lineAround(text: string, index: number): string {
	const start = text.lastIndexOf('\n', index - 1) + 1;
	const end = text.indexOf('\n', index);
	return text.slice(start, end === -1 ? text.length : end);
}

function isHighEntropyToken(value: string, ctx: MatchContext): boolean {
	const token = value.replace(/=+$/, '');
	if (token.length < 20 || token.length > 200) return false;
	if (/^[0-9a-fA-F-]+$/.test(token)) return false; // hex: hashes, UUIDs, commit ids
	if (!looksRandom(token)) return false;
	if (/^sha(?:1|256|384|512)-/.test(token)) return false;
	const index = ctx.match.index;
	if (/base64,$/.test(ctx.text.slice(Math.max(0, index - 7), index))) return false;
	if (token.includes('/')) {
		const segments = token.split('/').filter(Boolean);
		const wordy = segments.filter((s) => /^[A-Za-z][a-z]+(?:[A-Z][a-z]+)*\d{0,2}$|^[a-z0-9._-]+$/.test(s));
		if (token.startsWith('/') || (segments.length >= 2 && wordy.length * 2 >= segments.length)) return false;
	}
	// camelCase identifiers and words separated by - or _ aren't keys.
	if (/^(?:[A-Za-z][a-z]+|[A-Z]+|\d+)(?:[_-]?(?:[A-Z][a-z]+|[a-z]+|[A-Z]+|\d+))*$/.test(token)) {
		const words = token.match(/[A-Z]?[a-z]{3,}/g) ?? [];
		if (words.join('').length >= token.length * 0.6) return false;
	}
	if (CHECKSUM_LINE.test(lineAround(ctx.text, index))) return false;
	const threshold = Math.min(Math.log2(token.length), 5) * 0.82;
	return entropy(token) >= threshold;
}

/** Key names that hold secrets in assignments like `DB_PASSWORD=…` or `"apiKey": "…"`. */
const SECRET_KEY =
	/(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_.-]?key|apikey|access[_.-]?key|auth[_.-]?key|private[_.-]?key|client[_.-]?secret|credentials?|signing[_.-]?key|encryption[_.-]?key|master[_.-]?key|session[_.-]?key|_pin\b)/i;

/** Keys that mention a secret but hold something else: `token_url`, `max_tokens`, `password_min_length`… */
const NOT_SECRET_KEY =
	/(?:url|uri|endpoint|host|path|file|dir|length|len|size|count|type|kind|mode|expires?|expiry|expiration|ttl|timeout|name|field|label|header|prefix|min|max|limit|policy|prompt|hint|placeholder|format|regex|pattern|rotation|enabled|disabled|required|strength|reset|hash|id|ids|usage|used|budget|cost|price)$|^(?:max|min|num|total|n)[_.-]?tokens?|tokens?[_.-]?(?:count|limit|usage|budget)|tokenizer/i;

function assignmentKey(ctx: MatchContext): string {
	return ctx.match[1] ?? '';
}

function isSecretAssignment(value: string, ctx: MatchContext): boolean {
	const key = assignmentKey(ctx);
	if (!SECRET_KEY.test(key) || NOT_SECRET_KEY.test(key)) return false;
	if (isPlaceholder(value)) return false;
	if (value.toLowerCase() === key.toLowerCase()) return false;
	const passwordish = /pass|pwd|pin/i.test(key);
	if (/^\d+$/.test(value) && (!passwordish || value.length < 4)) return false;
	if (/^\d+(?:\.\d+)?[smhd]?$/.test(value) && !passwordish) return false;
	const quoted = ctx.match[2] !== undefined || ctx.match[3] !== undefined;
	if (!quoted) {
		if (/[()]/.test(value)) return false;
		// `password = req.body.password` reads a variable; it isn't a literal secret.
		if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value)) return false;
		// `api_key = API_KEY_FROM_ENV`: real keys aren't plain words (passwords sometimes are).
		if (!passwordish && /^[A-Za-z_]+$/.test(value) && value.length < 24) return false;
		// Mid-line, a bare word is more likely code than a secret, unless it looks random.
		const line = lineAround(ctx.text, ctx.match.index);
		const standalone =
			/^\s*(?:export\s+|-\s+|set\s+)?["']?[\w.-]+["']?\s*(?:=|:=|:|=>)\s*\S+\s*(?:[#;].*)?$/.test(line);
		if (!standalone && !(hasDigit(value) && /[A-Za-z]/.test(value) && value.length >= 6)) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------------------------
// Rules. Order matters only to break ties between overlapping matches of the same length.

const apiKey = (
	id: string,
	label: string,
	pattern: RegExp,
	severity: Severity = 'critical',
	extra: Partial<Rule> = {},
): Rule => ({
	id,
	kind: 'api-key',
	severity,
	label,
	placeholder: 'API_KEY',
	pattern,
	precise: true,
	...extra,
});

export const RULES: Rule[] = [
	{
		id: 'private-key',
		kind: 'private-key',
		severity: 'critical',
		label: 'Private key',
		placeholder: 'PRIVATE_KEY',
		pattern:
			// Up to the END line, or for a truncated key, the base64 lines that follow (also in JSON, with \n escapes).
			/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|(?:\\r|\\n|\s)*(?:[A-Za-z0-9+/=]{16,}(?:\\r|\\n|\s)*)*)/dg,
		precise: true,
	},
	{
		id: 'jwt',
		kind: 'jwt',
		severity: 'high',
		label: 'JSON Web Token',
		placeholder: 'JWT',
		pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/dg,
		precise: true,
	},
	{
		id: 'url-credentials',
		kind: 'credentials',
		severity: 'high',
		label: 'Username and password in a URL',
		placeholder: 'CREDENTIALS',
		pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:/?#@'"`<>]+:([^\s/?#@'"`<>]+))@[^\s'"`<>/?#]+/dgi,
		groups: [1],
		precise: true,
		validate: (_value, ctx) => !isPlaceholder(decodeURIComponentSafe(ctx.match[2] ?? '')),
	},
	apiKey('aws-access-key', 'AWS access key ID', /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/dg, 'high'),
	apiKey(
		'aws-secret-key',
		'AWS secret access key',
		/aws.{0,20}?(?:secret|sk).{0,20}?["']?\s*(?:=|:|=>)\s*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/dgi,
		'critical',
		{ groups: [1], validate: (value) => looksRandom(value) },
	),
	apiKey(
		'github-token',
		'GitHub token',
		/\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/dg,
	),
	apiKey('gitlab-token', 'GitLab token', /\bgl(?:pat|ptt|dt|rt|cbt|soat|ft|imt|agent)-[A-Za-z0-9_-]{20,}/dg),
	apiKey('slack-token', 'Slack token', /\bxox[abposre]-[A-Za-z0-9-]{10,}/dg, 'high'),
	apiKey(
		'slack-webhook',
		'Slack webhook URL',
		/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_/-]{20,}/dg,
		'high',
	),
	apiKey('stripe-live', 'Stripe live secret key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/dg),
	apiKey('stripe-test', 'Stripe test secret key', /\b(?:sk|rk)_test_[A-Za-z0-9]{16,}\b/dg, 'medium'),
	apiKey('stripe-webhook', 'Stripe webhook secret', /\bwhsec_[A-Za-z0-9+/=]{24,}/dg, 'high'),
	apiKey('anthropic', 'Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/dg),
	apiKey(
		'openai',
		'OpenAI API key',
		/\bsk-(?!ant-)(?:proj-|svcacct-|admin-|None-)?[A-Za-z0-9_-]{20,}/dg,
		'critical',
		{
			validate: (value) => looksRandom(value),
		},
	),
	apiKey('google-api-key', 'Google API key', /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/dg, 'high'),
	apiKey(
		'google-oauth-secret',
		'Google OAuth client secret',
		/\bGOCSPX-[A-Za-z0-9_-]{28}(?![A-Za-z0-9_-])/dg,
		'high',
	),
	apiKey('google-oauth-token', 'Google OAuth access token', /\bya29\.[0-9A-Za-z_-]{20,}/dg, 'high'),
	apiKey('twilio-api-key', 'Twilio API key', /\bSK[0-9a-fA-F]{32}\b/dg, 'high'),
	apiKey('twilio-account', 'Twilio account SID', /\bAC[0-9a-f]{32}\b/dg, 'low'),
	apiKey('sendgrid', 'SendGrid API key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/dg),
	apiKey('npm', 'npm access token', /\bnpm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/dg),
	apiKey('pypi', 'PyPI API token', /\bpypi-AgE[A-Za-z0-9_-]{50,}/dg),
	apiKey('huggingface', 'Hugging Face token', /\bhf_[A-Za-z0-9]{34,}(?![A-Za-z0-9])/dg, 'high'),
	apiKey('mailgun', 'Mailgun API key', /\bkey-[0-9a-f]{32}\b/dg, 'high'),
	apiKey('mailchimp', 'Mailchimp API key', /\b[0-9a-f]{32}-us\d{1,2}\b/dg, 'high'),
	apiKey('shopify', 'Shopify access token', /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/dg),
	apiKey('digitalocean', 'DigitalOcean token', /\bdo[por]_v1_[a-f0-9]{64}\b/dg),
	apiKey('telegram', 'Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])/dg, 'high'),
	apiKey('square', 'Square access token', /\bsq0(?:atp|csp)-[0-9A-Za-z_-]{22,43}\b/dg, 'high'),
	apiKey('azure-storage', 'Azure storage account key', /AccountKey=([A-Za-z0-9+/]{86}==)/dg, 'critical', {
		groups: [1],
	}),
	{
		id: 'auth-header',
		kind: 'token',
		severity: 'high',
		label: 'Authorization token',
		placeholder: 'TOKEN',
		pattern: /\b(?:bearer|basic|token)\s+([A-Za-z0-9._~+/-]{16,}=*)/dgi,
		groups: [1],
		validate: (value) => hasDigit(value) && /[A-Za-z]/.test(value) && !isPlaceholder(value),
	},
	{
		id: 'assignment',
		kind: 'password',
		severity: 'high',
		label: (ctx) => {
			const key = assignmentKey(ctx).replace(/^["']|["']$/g, '');
			return /pass|pwd|pin/i.test(key) ? `Password in ${key}` : `Secret in ${key}`;
		},
		placeholder: (ctx) => (/pass|pwd|pin/i.test(assignmentKey(ctx)) ? 'PASSWORD' : 'SECRET'),
		pattern:
			/(?<![\w.-])([A-Za-z_][\w.-]{0,60})["']?\s*(?:=|:=|:|=>)\s*(?:"([^"\r\n]{3,200})"|'([^'\r\n]{3,200})'|([^\s"'`,;#&|)\]}]{3,200}))/dg,
		groups: [2, 3, 4],
		validate: isSecretAssignment,
	},
	{
		id: 'card',
		kind: 'card',
		severity: 'high',
		label: 'Payment card number',
		placeholder: 'CARD',
		pattern: /(?<![\d.-])(?:\d{4}([ -])\d{4}\1\d{4}\1\d{4}|\d{4}([ -])\d{6}\2\d{4,5}|\d{13,19})(?!\d|\.\d)/dg,
		validate: isCardNumber,
	},
	{
		id: 'iban',
		kind: 'iban',
		severity: 'medium',
		label: 'Bank account (IBAN)',
		placeholder: 'IBAN',
		pattern: /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,3})?)\b/dg,
		validate: isIban,
	},
	{
		id: 'email',
		kind: 'email',
		severity: 'low',
		label: 'Email address',
		placeholder: 'EMAIL',
		pattern:
			/(?<![A-Za-z0-9._%+-])[A-Za-z0-9_%+-](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9_%+-])?@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])/dg,
		// icon@2x.png is a file name, not an address.
		validate: (value) => !/\.(?:png|jpe?g|gif|svg|webp|avif|ico|js|mjs|css|html?|json|map|ts)$/i.test(value),
	},
	{
		id: 'phone',
		kind: 'phone',
		severity: 'low',
		label: 'Phone number',
		placeholder: 'PHONE',
		pattern:
			/(?<![\w.+/-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}(?:[ .-]\d{2,4}){1,4}(?![\w/-]|\.\d)|(?<![\w.+/-])\+\d{8,15}(?![\w/-]|\.\d)/dg,
		validate: isPhone,
	},
	{
		id: 'ipv4',
		kind: 'ip',
		severity: 'low',
		label: 'IP address',
		placeholder: 'IP',
		pattern:
			/(?<![\d.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![\d]|\.\d)/dg,
		validate: isIpv4,
	},
	{
		id: 'ipv6',
		kind: 'ip',
		severity: 'low',
		label: 'IP address',
		placeholder: 'IP',
		pattern:
			/(?<![\w:.])(?:[0-9a-fA-F]{0,4}:){2,7}(?:[0-9a-fA-F]{1,4}|\d{1,3}(?:\.\d{1,3}){3})?(?![\w:]|\.\d)/dg,
		validate: (value) => isIpv6(value),
	},
	{
		id: 'entropy',
		kind: 'entropy',
		severity: 'medium',
		label: 'Random-looking string',
		placeholder: 'TOKEN',
		pattern: /(?<![A-Za-z0-9+/=_.-])[A-Za-z0-9+/_-]{20,}={0,2}(?![A-Za-z0-9+/=_-])/dg,
		validate: isHighEntropyToken,
	},
];

function decodeURIComponentSafe(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

// ---------------------------------------------------------------------------------------------
// Finding

export interface CustomTerm {
	/** The literal text to find (case-insensitive). */
	term: string;
	/** Placeholder prefix, e.g. "COMPANY". Default "TERM". */
	placeholder?: string;
}

/**
 * Parse custom terms, one per line. `Acme Corp = COMPANY` sets the placeholder prefix.
 * Blank lines and lines starting with # are ignored.
 */
export function parseCustomTerms(text: string): CustomTerm[] {
	const terms: CustomTerm[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const labelled = /^(.+?)\s*=\s*([A-Za-z][A-Za-z0-9_]{0,30})$/.exec(line);
		if (labelled) terms.push({ term: labelled[1]!, placeholder: labelled[2]!.toUpperCase() });
		else terms.push({ term: line });
	}
	return terms;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface FindOptions {
	/** Kinds to look for. Default: all except custom. */
	kinds?: Iterable<SecretKind>;
	custom?: CustomTerm[];
	/** Also flag other places where a found secret's value appears verbatim. Default true. */
	repeats?: boolean;
}

/** How many distinct found values to look for elsewhere in the text. */
const MAX_REPEAT_VALUES = 200;

interface Candidate extends Finding {
	precise: boolean;
	order: number;
}

/** Find secrets and personal data in `text`. Findings don't overlap and are sorted by position. */
export function findSecrets(text: string, options: FindOptions = {}): Finding[] {
	const kinds = new Set(options.kinds ?? RULES.map((r) => r.kind));
	const candidates: Candidate[] = [];

	RULES.forEach((rule, order) => {
		if (!kinds.has(rule.kind)) return;
		const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
		for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
			if (match[0] === '') {
				pattern.lastIndex++;
				continue;
			}
			const group = rule.groups?.find((g) => match![g] !== undefined) ?? 0;
			const value = match[group];
			const indices = match.indices?.[group];
			if (value === undefined || !indices) continue;
			const ctx: MatchContext = { text, match, group };
			if (rule.validate && !rule.validate(value, ctx)) continue;
			candidates.push({
				ruleId: rule.id,
				kind: rule.kind,
				severity: rule.severity,
				label: typeof rule.label === 'function' ? rule.label(ctx) : rule.label,
				placeholder: typeof rule.placeholder === 'function' ? rule.placeholder(ctx) : rule.placeholder,
				value,
				start: indices[0],
				end: indices[1],
				spanStart: match.index,
				spanEnd: match.index + match[0].length,
				precise: rule.precise ?? false,
				order,
			});
		}
	});

	for (const [i, { term, placeholder }] of (options.custom ?? []).entries()) {
		const trimmed = term.trim();
		if (!trimmed) continue;
		// Whole words only when the term starts or ends with a word character.
		const before = /^\w/.test(trimmed) ? '(?<![\\w])' : '';
		const after = /\w$/.test(trimmed) ? '(?![\\w])' : '';
		const pattern = new RegExp(`${before}${escapeRegExp(trimmed)}${after}`, 'giu');
		for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
			candidates.push({
				ruleId: 'custom',
				kind: 'custom',
				severity: 'low',
				label: `Custom term “${trimmed}”`,
				placeholder: placeholder ?? 'TERM',
				value: match[0],
				start: match.index,
				end: match.index + match[0].length,
				spanStart: match.index,
				spanEnd: match.index + match[0].length,
				precise: false,
				order: RULES.length + i,
			});
		}
	}

	// Known formats first, then the longest match: it hides the most.
	candidates.sort(
		(a, b) =>
			Number(b.precise) - Number(a.precise) ||
			b.spanEnd - b.spanStart - (a.spanEnd - a.spanStart) ||
			a.order - b.order ||
			a.start - b.start,
	);
	const claimed = new Uint8Array(text.length);
	const isFree = (start: number, end: number) => {
		for (let i = start; i < end; i++) if (claimed[i]) return false;
		return true;
	};
	const claim = (start: number, end: number) => claimed.fill(1, start, end);
	const findings: Finding[] = [];
	for (const candidate of candidates) {
		if (!isFree(candidate.spanStart, candidate.spanEnd)) continue;
		claim(candidate.spanStart, candidate.spanEnd);
		const { precise: _precise, order: _order, ...finding } = candidate;
		findings.push(finding);
	}

	// A password found in `DB_PASSWORD=…` may also appear on its own elsewhere. Only the first
	// distinct values are followed up, so huge logs full of tokens stay fast.
	if (options.repeats !== false) {
		const seen = new Set<string>();
		const isWordChar = (index: number) => /[A-Za-z0-9]/.test(text[index] ?? '');
		for (const finding of [...findings]) {
			const { value } = finding;
			if (value.length < 6 || value.length > 500 || seen.has(value) || finding.kind === 'custom') continue;
			if (seen.size >= MAX_REPEAT_VALUES) break;
			seen.add(value);
			for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
				const end = start + value.length;
				if (isWordChar(start - 1) || isWordChar(end) || !isFree(start, end)) continue;
				claim(start, end);
				findings.push({ ...finding, start, end, spanStart: start, spanEnd: end, repeat: true });
			}
		}
	}

	return findings.sort((a, b) => a.start - b.start);
}

/**
 * Hide most of a secret for display: `AKIA…MPLE` style for long keys, dots only for short
 * values and passwords.
 */
export function maskValue(value: string, kind?: SecretKind): string {
	const compact = value.replace(/\s+/g, ' ');
	if (kind === 'private-key') {
		const header = /-----BEGIN [A-Z0-9 ]+-----/.exec(compact)?.[0] ?? 'Private key';
		return `${header} ••••••••`;
	}
	if (kind === 'password' || kind === 'credentials' || compact.length < 12) {
		return `${'•'.repeat(Math.min(Math.max(compact.length, 6), 12))}`;
	}
	const keep = compact.length >= 24 ? 4 : 2;
	return `${compact.slice(0, keep)}${'•'.repeat(Math.min(compact.length - keep * 2, 12))}${compact.slice(-2)}`;
}
