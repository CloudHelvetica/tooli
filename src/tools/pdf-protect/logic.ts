/**
 * Protect a PDF with AES-256: a password to open it, restrictions that only the owner
 * (permissions) password lifts, or both. Pure — the encryption itself is ~/lib/pdf-security.
 */
import { ALL_PERMISSIONS, PERMISSIONS, permissionValue, type Permission } from '~/lib/pdf-crypt';
import { encryptPdf, loadAnyPdf, type ProtectOptions } from '~/lib/pdf-security';

export { ALL_PERMISSIONS, PERMISSIONS, type Permission };

export const ALREADY_PROTECTED = 'This PDF already has a password: enter it to change the protection.';

export interface ProtectSettings {
	/** Require a password to open the PDF. */
	open: boolean;
	userPassword: string;
	userConfirm: string;
	/** Restrict what can be done without the permissions password. */
	restrict: boolean;
	ownerPassword: string;
	ownerConfirm: string;
	/** What stays allowed when restricted. */
	allowed: Permission[];
	/** Leave the XMP metadata readable without the password. */
	plainMetadata: boolean;
}

/** Allowed by default when restricting: printing and screen readers. */
export const DEFAULT_ALLOWED: Permission[] = ['print', 'printHighQuality', 'accessibility'];

/** Permissions another one includes, as readers apply them: comments include filling forms, editing includes page assembly. */
export const IMPLIED: Partial<Record<Permission, Permission>> = { fillForms: 'annotate', assemble: 'modify' };

/** Why these settings can't be used, or undefined when they can. */
export function checkSettings(settings: ProtectSettings): string | undefined {
	if (!settings.open && !settings.restrict)
		return 'Choose a password to open the PDF, restrictions, or both.';
	if (settings.open) {
		if (!settings.userPassword) return 'Enter a password to open the PDF.';
		if (settings.userPassword !== settings.userConfirm) return "The passwords to open don't match.";
	}
	if (settings.restrict) {
		if (!settings.ownerPassword) return 'Enter a permissions password.';
		if (settings.ownerPassword !== settings.ownerConfirm) return "The permissions passwords don't match.";
		if (settings.open && settings.ownerPassword === settings.userPassword)
			return 'Use a different permissions password: with the same one, anyone who can open the PDF could lift the restrictions.';
	}
	return undefined;
}

/** Normalise the allowed list: high-quality printing needs printing; implied permissions are added. */
export function effectivePermissions(allowed: Iterable<Permission>): Permission[] {
	const set = new Set(allowed);
	if (!set.has('print')) set.delete('printHighQuality');
	for (const [permission, by] of Object.entries(IMPLIED)) if (set.has(by)) set.add(permission as Permission);
	return ALL_PERMISSIONS.filter((p) => set.has(p));
}

/** The passwords and /P to encrypt with. Without restrictions the open password is also the owner password. */
export function protectOptions(settings: ProtectSettings): ProtectOptions {
	const userPassword = settings.open ? settings.userPassword : '';
	return {
		userPassword,
		ownerPassword: settings.restrict ? settings.ownerPassword : userPassword,
		permissions: permissionValue(
			settings.restrict ? effectivePermissions(settings.allowed) : ALL_PERMISSIONS,
		),
		encryptMetadata: !settings.plainMetadata,
	};
}

const list = (items: string[]) => new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(items);
const lower = (permission: Permission) => PERMISSIONS[permission].label.toLowerCase();

/** One or two sentences on what the protected PDF will ask for and allow. */
export function describeProtection(settings: ProtectSettings): string {
	if (!settings.restrict)
		return 'Needs the password to open. Anyone who has it can do anything with the PDF.';
	const allowed = effectivePermissions(settings.allowed);
	const blocked = ALL_PERMISSIONS.filter((p) => !allowed.includes(p));
	const who = settings.open ? 'Needs the password to open.' : 'Anyone can open it.';
	if (!blocked.length)
		return `${who} Nothing is restricted, but only the permissions password can add restrictions.`;
	const allows = allowed.length ? `allow only ${list(allowed.map(lower))}` : 'allow nothing beyond reading';
	return `${who} Without the permissions password, apps that respect permissions ${allows}.`;
}

// ----- Password strength -----

/** Passwords and password words that are always tried first. */
const COMMON = new Set(
	(
		'123456 password 12345678 qwerty 123456789 12345 1234 111111 1234567 dragon 123123 baseball abc123 football ' +
		'monkey letmein 696969 shadow master 666666 qwertyuiop 123321 mustang 1234567890 michael 654321 superman ' +
		'1qaz2wsx 7777777 121212 000000 qazwsx 123qwe killer trustno1 jordan jennifer zxcvbnm asdfgh hunter buster ' +
		'soccer harley batman andrew tigger sunshine iloveyou 2000 charlie robert thomas hockey ranger daniel ' +
		'starwars klaster 112233 george computer michelle jessica pepper 1111 zxcvbn 555555 11111111 131313 ' +
		'freedom 777777 pass maggie 159753 aaaaaa ginger princess joshua cheese amanda summer love ashley nicole ' +
		'chelsea biteme matthew access yankees 987654321 dallas austin thunder taylor matrix admin welcome login ' +
		'secret passw0rd p@ssword p@ssw0rd changeme default letmein1 hello hello123 qwerty123 password1 ' +
		'password123 iloveyou1 abcdef abcd1234 aa123456 admin123 root toor test test123 guest user pdf document ' +
		'confidential private'
	).split(' '),
);

const LEET: Record<string, string> = {
	'0': 'o',
	'1': 'i',
	'3': 'e',
	'4': 'a',
	'5': 's',
	'7': 't',
	'@': 'a',
	$: 's',
	'!': 'i',
};
const unleet = (text: string) => text.replace(/[013457@$!]/g, (c) => LEET[c]!);

const RUNS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiopasdfghjklzxcvbnm'];

export type StrengthLabel = 'Very weak' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';

export interface Strength {
	/** 0 (very weak) to 4 (very strong). */
	score: 0 | 1 | 2 | 3 | 4;
	label: StrengthLabel;
	/** A rough estimate of the guesses needed, as bits. */
	bits: number;
	/** What would make it stronger, or a reminder when it is strong. */
	advice: string;
}

function classOf(char: string): 'lower' | 'upper' | 'digit' | 'symbol' | 'other' {
	if (/[a-z]/.test(char)) return 'lower';
	if (/[A-Z]/.test(char)) return 'upper';
	if (/[0-9]/.test(char)) return 'digit';
	if (/[\x20-\x7e]/.test(char)) return 'symbol';
	return 'other';
}

const POOL = { lower: 26, upper: 26, digit: 10, symbol: 33, other: 100 };

/** Whether `char` repeats `prev` or continues a run such as abc, 321 or qwe. */
function patterned(prev: string | undefined, char: string): boolean {
	if (prev === undefined) return false;
	if (prev === char) return true;
	return RUNS.some((run) => {
		const at = run.indexOf(prev);
		return at >= 0 && (run[at + 1] === char || run[at - 1] === char);
	});
}

const patternCount = (text: string) => [...text].filter((char, i) => patterned(text[i - 1], char)).length;

/** Common passwords that are words someone might build a password from (not runs such as qwerty). */
const COMMON_WORDS = [...COMMON].filter(
	(word) => word.length >= 4 && /^[a-z]+$/.test(word) && patternCount(word) < word.length / 2,
);

/**
 * A rough, offline estimate of how hard a password is to guess: character variety and length,
 * with little credit for common passwords, words (a run of letters counts about as much as a
 * word from a large dictionary), years, repeats and runs such as abc, 123 or qwerty. Like any
 * such meter it is guidance, not a guarantee.
 */
export function passwordStrength(password: string): Strength {
	const chars = [...password];
	if (!chars.length) return { score: 0, label: 'Very weak', bits: 0, advice: 'Enter a password.' };
	const lower = password.toLowerCase();
	const trimmed = lower.replace(/^[^a-z]+|[^a-z]+$/g, '');
	if ([lower, trimmed, unleet(lower), unleet(trimmed)].some((c) => c.length >= 3 && COMMON.has(c)))
		return {
			score: 0,
			label: 'Very weak',
			bits: 10,
			advice: 'This is one of the most common passwords: it would be guessed almost at once.',
		};

	const classes = new Set(chars.map(classOf));
	const perChar = Math.log2([...classes].reduce((sum, c) => sum + POOL[c], 0));
	const lowerChars = [...lower];
	const charBits = (from: number, to: number) => {
		let sum = 0;
		for (let i = from; i < to; i++) sum += patterned(lowerChars[i - 1], lowerChars[i]!) ? 1.5 : perChar;
		return sum;
	};
	const tokens = [...password.matchAll(/\p{L}+|\p{N}+|[^\p{L}\p{N}]/gu)];
	const isWord = (text = '') => /^\p{L}/u.test(text);
	let bits = 0;
	let words = false;
	let at = 0;
	for (const [index, match] of tokens.entries()) {
		const token = [...match[0]];
		const from = at;
		at += token.length;
		if (/^\p{L}{4,}$/u.test(match[0])) {
			const word = match[0].toLowerCase();
			const common = COMMON_WORDS.filter((w) => word.includes(w));
			if (common.length) words = true;
			const longest = Math.max(0, ...common.map((w) => w.length));
			bits +=
				Math.min(
					charBits(from, at),
					11 + token.length,
					common.length ? 10 + 2 * (token.length - longest) : Infinity,
				) + (/[A-Z]/.test(match[0]) ? 1 : 0);
		} else if (/^(19|20)\d\d$/.test(match[0])) bits += 7;
		else if (
			token.length === 1 &&
			!/[\p{L}\p{N}]/u.test(match[0]) &&
			isWord(tokens[index - 1]?.[0]) &&
			isWord(tokens[index + 1]?.[0])
		)
			bits += 2; // a separator between words
		else bits += charBits(from, at);
	}
	bits = Math.round(bits);
	const score = bits < 30 ? 0 : bits < 45 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
	const label = (['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'] as const)[score];
	let advice: string;
	if (score >= 3) advice = "Good. Keep it somewhere safe: if it's forgotten, nobody can open the PDF.";
	else if (chars.length < 12)
		advice = 'Make it longer: 12 or more characters, or four or more unrelated words.';
	else if (words) advice = 'Avoid common words and passwords, or add more unrelated words.';
	else if (patternCount(lower) >= chars.length / 4)
		advice = 'Avoid repeated characters and runs such as abc, 123 or qwerty.';
	else if (classes.size < 3) advice = 'Make it longer, or mix in capitals, digits and symbols.';
	else advice = 'Make it a few characters longer, or add another word.';
	return { score, label, bits, advice };
}

// ----- Protecting -----

/**
 * Encrypt a PDF (given unencrypted) with these settings. Throws a readable Error for bad
 * settings or files.
 */
export async function protectPdf(
	bytes: Uint8Array,
	settings: ProtectSettings,
	onProgress?: (done: number, total: number) => void,
): Promise<Uint8Array> {
	const problem = checkSettings(settings);
	if (problem) throw new Error(problem);
	const loaded = await loadAnyPdf(bytes);
	if (loaded.encrypted) throw new Error(ALREADY_PROTECTED);
	return encryptPdf(loaded.doc, protectOptions(settings), onProgress);
}
