import { describe, expect, it } from 'vitest';
import {
	entropy,
	findSecrets,
	isIban,
	isIpv6,
	isPlaceholder,
	luhn,
	maskValue,
	parseCustomTerms,
	RULES,
	type SecretKind,
} from './secrets';

const ids = (text: string, kinds?: SecretKind[]) => findSecrets(text, { kinds }).map((f) => f.ruleId);
const values = (text: string, kinds?: SecretKind[]) => findSecrets(text, { kinds }).map((f) => f.value);

describe('secrets: known key formats', () => {
	const cases: [string, string][] = [
		['AKIAIOSFODNN7EXAMPLE', 'aws-access-key'],
		['ghp_1234567890abcdefghijklmnopqrstuvwxyzAB', 'github-token'],
		['github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789', 'github-token'],
		['glpat-xYz123AbC456dEf789gHi0', 'gitlab-token'],
		['xoxb-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx', 'slack-token'],
		['https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX', 'slack-webhook'],
		['sk_live_51HxYzAbCdEfGhIjKlMnOpQrSt', 'stripe-live'],
		['rk_test_51HxYzAbCdEfGhIjKlMnOpQrSt', 'stripe-test'],
		['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'stripe-webhook'],
		['sk-ant-api03-AbCdEf123456_GhIjKl789012-MnOpQr345678StUvWx', 'anthropic'],
		['sk-proj-Abc123Def456Ghi789Jkl012Mno345Pqr678', 'openai'],
		['AIzaSyDdI0hCZtE6vySjMm-WEfRq3CPzqKqqsHI', 'google-api-key'],
		['GOCSPX-AbCdEfGhIjKlMnOpQrStUvWxYz12', 'google-oauth-secret'],
		['SK0123456789abcdef0123456789abcdef', 'twilio-api-key'],
		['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', 'sendgrid'],
		['npm_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'npm'],
		['hf_AbCdEfGhIjKlMnOpQrStUvWxYz01234567', 'huggingface'],
		['key-0123456789abcdef0123456789abcdef', 'mailgun'],
		['shpat_0123456789abcdef0123456789abcdef', 'shopify'],
		['123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw1', 'telegram'],
	];
	it.each(cases)('finds %s', (key, rule) => {
		expect(ids(`token: ${key}\n`)).toEqual([rule]);
		expect(values(`See ${key} here`)).toEqual([key]);
	});

	it('finds AWS secret keys next to their variable name', () => {
		const found = findSecrets('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
		expect(found.map((f) => [f.ruleId, f.value])).toEqual([
			['aws-secret-key', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
		]);
	});

	it('does not take a sk-learn style word for an OpenAI key', () => {
		expect(ids('pip install sk-learn-and-other-packages-today')).toEqual([]);
	});
});

describe('secrets: private keys, tokens and URLs', () => {
	it('finds PEM private keys, also inside JSON strings and when truncated', () => {
		const pem =
			'-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0t\n-----END RSA PRIVATE KEY-----';
		expect(values(`key:\n${pem}\nafter`)).toEqual([pem]);
		const json = `{"private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----\\n", "x": 1}`;
		expect(values(json)).toEqual([
			'-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----',
		]);
		const truncated =
			'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\nAAAAAAABAAAAMwAAAAtzc2gtZW\n\nThat was my key.';
		expect(values(truncated)[0]).toBe(
			'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\nAAAAAAABAAAAMwAAAAtzc2gtZW\n\n',
		);
		// Public keys and certificates are not secret.
		expect(
			ids('-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----', [
				'private-key',
			]),
		).toEqual([]);
	});

	it('finds JWTs, and prefers them over the Authorization header around them', () => {
		const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123def456';
		expect(findSecrets(`Authorization: Bearer ${jwt}`).map((f) => [f.ruleId, f.value])).toEqual([
			['jwt', jwt],
		]);
	});

	it('finds other bearer tokens', () => {
		expect(values('curl -H "Authorization: Bearer 9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c"')).toEqual([
			'9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c',
		]);
		expect(ids('Use a bearer token in the header for every request')).toEqual([]);
	});

	it('finds credentials in URLs but not placeholders', () => {
		const found = findSecrets('DATABASE_URL=postgres://admin:s3cr3tPass@db.internal:5432/app');
		expect(found.map((f) => [f.ruleId, f.value])).toEqual([['url-credentials', 'admin:s3cr3tPass']]);
		expect(ids('postgres://user:password@localhost/db')).toEqual([]);
		expect(ids('redis://:${REDIS_PASSWORD}@cache:6379')).toEqual([]);
	});
});

describe('secrets: assignments', () => {
	it('finds secrets assigned in .env, YAML, JSON and code', () => {
		expect(values('DB_PASSWORD=hunter2!x\n')).toEqual(['hunter2!x']);
		expect(values('export API_TOKEN="a1b2c3d4e5f6"\n')).toEqual(['a1b2c3d4e5f6']);
		expect(values('  password: correct horse\n')).toEqual([]);
		expect(values('  password: "correct horse battery"\n')).toEqual(['correct horse battery']);
		expect(values('{"client_secret": "Zx81!kq_LmN0"}')).toEqual(['Zx81!kq_LmN0']);
		expect(values("const apiKey = 'q9W8e7R6t5Y4';")).toEqual(['q9W8e7R6t5Y4']);
		expect(values('db.password = hunter2\n')).toEqual(['hunter2']);
	});

	it('names the variable and picks PASSWORD or SECRET', () => {
		const [password] = findSecrets('DB_PASSWORD=hunter2!x');
		expect(password).toMatchObject({ label: 'Password in DB_PASSWORD', placeholder: 'PASSWORD' });
		const [secret] = findSecrets('"signing_key": "Zx81!kq_LmN0"');
		expect(secret).toMatchObject({ label: 'Secret in signing_key', placeholder: 'SECRET' });
	});

	it('ignores placeholders, references and non-secret settings', () => {
		const text = [
			'API_KEY=${API_KEY}',
			'PASSWORD=changeme',
			'SECRET=<your-secret-here>',
			'TOKEN=xxxxxxxx',
			'password: null',
			'secret: {{ secrets.DEPLOY_KEY }}',
			'max_tokens: 4096',
			'token_url: https://example.com/oauth/token',
			'password_min_length = 12',
			'const password = req.body.password;',
			'api_key = settings.API_KEY',
			'api_key = API_KEY_FROM_ENV',
			'token = generate_token()',
			'if (password === "hunter2") {',
			'"type": "password"',
		].join('\n');
		expect(findSecrets(text, { kinds: ['password'] })).toEqual([]);
	});

	it('also finds a found secret where it appears again on its own', () => {
		const found = findSecrets('DB_PASSWORD=hunter2!x\nlogin failed for hunter2!x\nhunter2!xy is different');
		expect(found.map((f) => [f.value, f.repeat ?? false])).toEqual([
			['hunter2!x', false],
			['hunter2!x', true],
		]);
		expect(findSecrets('DB_PASSWORD=hunter2!x\nhunter2!x', { repeats: false })).toHaveLength(1);
	});
});

describe('secrets: personal and financial data', () => {
	it('finds emails but not retina image names', () => {
		expect(values('Mail jane.doe+news@mail.example.co.uk today')).toEqual([
			'jane.doe+news@mail.example.co.uk',
		]);
		expect(values('icon@2x.png and logo@3x.webp')).toEqual([]);
	});

	it('finds phone numbers in common layouts, not dates or versions', () => {
		expect(
			values('+44 20 7946 0958, (555) 123-4567, 555.123.4567, +14155550123, 020 7946 0958', ['phone']),
		).toEqual(['+44 20 7946 0958', '(555) 123-4567', '555.123.4567', '+14155550123', '020 7946 0958']);
		expect(values('2024-01-15 12:30:45, v1.2.3, order 1234 5678, 192.168.1.10, 3.14159', ['phone'])).toEqual(
			[],
		);
	});

	it('finds IPv4 and IPv6 addresses, but not loopback, times or MAC addresses', () => {
		expect(values('from 192.168.1.10 and 2001:db8:85a3::8a2e:370:7334 and fe80::1', ['ip'])).toEqual([
			'192.168.1.10',
			'2001:db8:85a3::8a2e:370:7334',
			'fe80::1',
		]);
		expect(values('127.0.0.1 ::1 0.0.0.0 12:30:45 aa:bb:cc:dd:ee:ff 999.1.1.1 1.2.3.4.5', ['ip'])).toEqual(
			[],
		);
		expect(isIpv6('::ffff:192.0.2.1')).toBe(true);
		expect(isIpv6('1:2:3:4:5:6:7:8')).toBe(true);
		expect(isIpv6('1:2:3:4:5:6:7')).toBe(false);
		expect(isIpv6('1::2::3')).toBe(false);
	});

	it('finds card numbers that pass the Luhn check', () => {
		expect(values('Card 4111 1111 1111 1111 12/26, 4111-1111-1111-1111, 378282246310005', ['card'])).toEqual([
			'4111 1111 1111 1111',
			'4111-1111-1111-1111',
			'378282246310005',
		]);
		expect(values('4111 1111 1111 1112, 1234567890123456, 0000000000000000', ['card'])).toEqual([]);
		expect(luhn('79927398713')).toBe(true);
		expect(luhn('79927398710')).toBe(false);
	});

	it('finds IBANs that pass the mod-97 check', () => {
		expect(values('GB82 WEST 1234 5698 7654 32 AND DE89370400440532013000', ['iban'])).toEqual([
			'GB82 WEST 1234 5698 7654 32',
			'DE89370400440532013000',
		]);
		expect(isIban('GB82WEST12345698765433')).toBe(false);
		expect(isIban('XX82WEST12345698765432')).toBe(false);
	});
});

describe('secrets: random-looking strings', () => {
	it('flags random tokens', () => {
		expect(values('random: Xk9mQ2vL8pR4tZ7wN3bY6cF1hJ5sD0gA', ['entropy'])).toEqual([
			'Xk9mQ2vL8pR4tZ7wN3bY6cF1hJ5sD0gA',
		]);
	});

	it('ignores hashes, UUIDs, paths, identifiers and data URIs', () => {
		const text = [
			'"integrity": "sha512-Q4bK9tZ0cF8w2d3hJk5lMn6oPq7rSt8uVw9xYz0AbCdEfGhIjKlMnOpQrStUvWxYz=="',
			'commit 3f786850e387550fdab836ed7e6dc881de23001b',
			'id 550e8400-e29b-41d4-a716-446655440000',
			'path /Users/David/Projects/App2/src/components/HeaderMenu.astro',
			'see src/components/HeaderMenu2/index.astro',
			'call getUserAccountSettingsForTenant2 now',
			'const MAX_RETRY_COUNT_FOR_UPLOAD_V2 = 3',
			'<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk">',
			'checksum: Xk9mQ2vL8pR4tZ7wN3bY6cF1hJ5sD0gA',
		].join('\n');
		expect(values(text, ['entropy'])).toEqual([]);
		expect(entropy('aaaa')).toBe(0);
		expect(entropy('abcd')).toBe(2);
	});
});

describe('secrets: overlaps, custom terms and masking', () => {
	it('never returns overlapping findings', () => {
		const text = 'postgres://jane@example.com:p4ssw0rd!@db.example.com/x jane@example.com 4111111111111111';
		const found = findSecrets(text);
		for (let i = 1; i < found.length; i++)
			expect(found[i]!.spanStart).toBeGreaterThanOrEqual(found[i - 1]!.spanEnd);
	});

	it('matches custom terms case-insensitively, as whole words', () => {
		const custom = parseCustomTerms('Acme Corp = company\n# a comment\n\nJane\nbilling.internal');
		expect(custom).toEqual([
			{ term: 'Acme Corp', placeholder: 'COMPANY' },
			{ term: 'Jane' },
			{ term: 'billing.internal' },
		]);
		const found = findSecrets('ACME corp hired Jane (not Janet) at billing.internal', { kinds: [], custom });
		expect(found.map((f) => [f.value, f.placeholder])).toEqual([
			['ACME corp', 'COMPANY'],
			['Jane', 'TERM'],
			['billing.internal', 'TERM'],
		]);
	});

	it('lets a longer match win over a custom term inside it', () => {
		const found = findSecrets('mail bob@acme.com', { custom: [{ term: 'acme' }] });
		expect(found.map((f) => f.ruleId)).toEqual(['email']);
	});

	it('masks values', () => {
		expect(maskValue('AKIAIOSFODNN7EXAMPLE')).toBe('AK••••••••••••••••LE'.replace(/•+/, '•'.repeat(12)));
		expect(maskValue('ghp_1234567890abcdefghijklmnopqrstuvwxyzAB')).toBe(`ghp_${'•'.repeat(12)}AB`);
		expect(maskValue('hunter2', 'password')).toBe('•••••••');
		expect(maskValue('abc')).toBe('••••••');
		expect(maskValue('-----BEGIN RSA PRIVATE KEY-----\nMIIE', 'private-key')).toBe(
			'-----BEGIN RSA PRIVATE KEY----- ••••••••',
		);
	});

	it('recognises placeholders', () => {
		for (const v of [
			'${X}',
			'$X',
			'{{ x }}',
			'<token>',
			'changeme',
			'your-api-key',
			'xxx',
			'****',
			'process.env.KEY',
			'insert_key_here',
		])
			expect(isPlaceholder(v), v).toBe(true);
		for (const v of ['hunter2!x', 'q9W8e7R6t5Y4', 'Tr0ub4dor&3']) expect(isPlaceholder(v), v).toBe(false);
	});

	it('every rule has the flags it needs', () => {
		for (const rule of RULES) {
			expect(rule.pattern.global, rule.id).toBe(true);
			expect(rule.pattern.hasIndices, rule.id).toBe(true);
		}
	});
});
